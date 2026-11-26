import { useEffect, useState } from 'react';

// Per-device flag (localStorage). Defaults to ON when unset — for everyone since
// 2026-10 (it used to be OFF for fresh seed setups: SeedSetup wrote '0'). Users
// who got that '0' keep it — it can't be told apart from a deliberate opt-out.
const KEY = 'sn_rpg_mode';

export function readRpgMode(): boolean {
  const v = localStorage.getItem(KEY);
  if (v === '1') return true;
  if (v === '0') return false;
  return true; // default for existing users
}

export function setRpgMode(enabled: boolean): void {
  localStorage.setItem(KEY, enabled ? '1' : '0');
  window.dispatchEvent(new CustomEvent('sn_rpg_mode_change'));
}

export function useRpgMode(): [boolean, (v: boolean) => void] {
  const [enabled, setEnabled] = useState(readRpgMode);

  useEffect(() => {
    const onChange = () => setEnabled(readRpgMode());
    window.addEventListener('sn_rpg_mode_change', onChange);
    window.addEventListener('storage', onChange);
    return () => {
      window.removeEventListener('sn_rpg_mode_change', onChange);
      window.removeEventListener('storage', onChange);
    };
  }, []);

  return [enabled, (v: boolean) => { setRpgMode(v); setEnabled(v); }];
}
