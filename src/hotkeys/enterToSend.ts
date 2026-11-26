import { useSyncExternalStore } from 'react';

// "Enter sends" preference (editor-level, NOT a global hotkey).
//
// false (default): Enter = newline, Ctrl/Cmd+Enter = submit.
// true:            Enter = submit, Ctrl/Cmd+Enter & Shift+Enter = newline.
//
// The editor reads getEnterToSend() at keypress time, so it's always current.

const LS_KEY = 'sn_enter_to_send';

let value = (() => {
  try { return localStorage.getItem(LS_KEY) === '1'; } catch { return false; }
})();

const subs = new Set<() => void>();

export function getEnterToSend(): boolean { return value; }

export function setEnterToSend(next: boolean): void {
  value = next;
  try { localStorage.setItem(LS_KEY, next ? '1' : '0'); } catch { /* ignore */ }
  subs.forEach(f => f());
}

function subscribe(fn: () => void): () => void {
  subs.add(fn);
  return () => { subs.delete(fn); };
}

/** React binding for the settings toggle. */
export function useEnterToSend(): boolean {
  return useSyncExternalStore(subscribe, getEnterToSend, getEnterToSend);
}
