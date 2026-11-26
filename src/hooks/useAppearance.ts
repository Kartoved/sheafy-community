import { useEffect, useState } from 'react';
import { THEMES, type ThemeId } from '../themes';

// Single source of truth for theme + font + font-size. Each setter persists
// to localStorage and mirrors the change to `<html data-theme>` / CSS vars
// so the rest of the app picks it up automatically.

const DESIGN_VERSION = 'onyx-v1';

export const FONT_FAMILIES: Record<string, string> = {
  'Courier Prime': "'Courier Prime', 'Courier New', monospace",
  'Source Code Pro': "'Source Code Pro', 'Courier New', monospace",
  'Inter (Base)': "'Inter', system-ui, -apple-system, sans-serif",
  'Bitter (Serif)': "'Bitter', Georgia, serif",
  'Cormorant Garamond': "'Cormorant Garamond', Georgia, serif",
  'System Stack': "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
};

export interface AppearanceState {
  theme: ThemeId;
  font: string;
  fontSize: number;
  setTheme: (t: ThemeId) => void;
  setFont: (f: string) => void;
  setFontSize: (n: number) => void;
}

export function useAppearance(): AppearanceState {
  const validThemeIds = new Set(THEMES.map(t => t.id));

  const [theme, setThemeRaw] = useState<ThemeId>(() => {
    if (localStorage.getItem('design_version') !== DESIGN_VERSION) {
      localStorage.setItem('design_version', DESIGN_VERSION);
      localStorage.setItem('theme', 'onyx');
      localStorage.setItem('sn_font', 'Inter (Base)');
      return 'onyx';
    }
    const saved = localStorage.getItem('theme');
    return (saved && validThemeIds.has(saved as ThemeId) ? saved : 'onyx') as ThemeId;
  });

  const [font, setFont] = useState<string>(() => {
    return localStorage.getItem('sn_font') || 'Courier Prime';
  });

  const [fontSize, setFontSize] = useState<number>(() => {
    return Number(localStorage.getItem('sn_font_size')) || 15;
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme === 'light' ? '' : theme);
    localStorage.setItem('theme', theme);
  }, [theme]);

  useEffect(() => {
    const family = FONT_FAMILIES[font] || FONT_FAMILIES['Courier Prime'];
    // The chosen font drives the WHOLE app. We point both --font-body and
    // --font-mono at it (inline on <html>, so it overrides every theme's own
    // --font-mono definition) — otherwise "mono data" spots (timestamps,
    // counters, pomodoro digits, chips) would keep DM Mono and the picker
    // would feel half-applied.
    document.documentElement.style.setProperty('--font-body', family);
    document.documentElement.style.setProperty('--font-mono', family);
    localStorage.setItem('sn_font', font);
  }, [font]);

  useEffect(() => {
    document.documentElement.style.setProperty('--font-size-base', fontSize + 'px');
    // Unitless scale (default size 15 → 1.0) feeds the root font-size so the
    // whole rem-based interface scales with the slider, not just note content.
    document.documentElement.style.setProperty('--ui-scale', String(fontSize / 15));
    localStorage.setItem('sn_font_size', String(fontSize));
  }, [fontSize]);

  // Theme switch also resets the font to that theme's default — feels right
  // because each theme is designed around a specific type stack.
  const setTheme = (next: ThemeId) => {
    setThemeRaw(next);
    const meta = THEMES.find(t => t.id === next);
    if (meta) setFont(meta.defaultFont);
  };

  return { theme, font, fontSize, setTheme, setFont, setFontSize };
}
