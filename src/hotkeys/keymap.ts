// Keymap store: commandId → binding. Defaults live in commands.ts; user
// overrides persist in localStorage('sn_keymap', only the diffs). The store is a
// tiny observable so the settings UI and the dispatcher stay in sync without
// prop-drilling.

import { COMMANDS } from './commands';

export type Keymap = Record<string, string>;

const LS_KEY = 'sn_keymap';

export const isMac =
  typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);

export function defaultKeymap(): Keymap {
  const m: Keymap = {};
  for (const c of COMMANDS) m[c.id] = c.defaultBinding;
  return m;
}

function load(): Keymap {
  const base = defaultKeymap();
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const diff = JSON.parse(raw) as Keymap;
      for (const id in diff) if (id in base) base[id] = diff[id];
    }
  } catch { /* ignore corrupt value */ }
  return base;
}

let current: Keymap = load();
const subs = new Set<() => void>();
const emit = () => subs.forEach(f => f());

function persist(): void {
  // Store only bindings that differ from the default, so future default changes
  // still reach users who never customised that command.
  const def = defaultKeymap();
  const diff: Keymap = {};
  for (const id in current) if (current[id] !== def[id]) diff[id] = current[id];
  try { localStorage.setItem(LS_KEY, JSON.stringify(diff)); } catch { /* quota / private mode */ }
}

export function getKeymap(): Keymap { return current; }

export function subscribeKeymap(fn: () => void): () => void {
  subs.add(fn);
  return () => { subs.delete(fn); };
}

export function setBinding(id: string, binding: string): void {
  current = { ...current, [id]: binding };
  persist();
  emit();
}

export function resetBinding(id: string): void {
  const def = defaultKeymap();
  current = { ...current, [id]: def[id] };
  persist();
  emit();
}

export function resetAllBindings(): void {
  current = defaultKeymap();
  persist();
  emit();
}

// ── Event ↔ binding ─────────────────────────────────────────────────────────

/** Canonical binding string for a keyboard event, or null for a bare modifier. */
export function eventToBinding(e: KeyboardEvent): string | null {
  const k = e.key;
  if (k === 'Control' || k === 'Shift' || k === 'Alt' || k === 'Meta' || k === 'Dead') return null;
  const parts: string[] = [];
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (mod) parts.push('mod');
  if (isMac && e.ctrlKey) parts.push('ctrl'); // on mac, Ctrl is distinct from ⌘
  if (e.altKey) parts.push('alt');
  if (e.shiftKey) parts.push('shift');
  let key = k.toLowerCase();
  if (key === ' ' || key === 'spacebar') key = 'space';
  parts.push(key);
  return parts.join('+');
}

const TOKEN_LABEL: Record<string, string> = {
  mod: isMac ? '⌘' : 'Ctrl',
  ctrl: isMac ? '⌃' : 'Ctrl',
  alt: isMac ? '⌥' : 'Alt',
  shift: isMac ? '⇧' : 'Shift',
};
const KEY_LABEL: Record<string, string> = {
  space: 'Space', arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→',
  escape: 'Esc', enter: 'Enter', backspace: '⌫', tab: 'Tab',
};

/** Human-readable label for a binding, e.g. "mod+]" → "Ctrl + ]" / "⌘ ]". */
export function prettyBinding(binding: string | null | undefined): string {
  if (!binding) return '—';
  const parts = binding.split('+');
  const out = parts.map(p => {
    if (TOKEN_LABEL[p]) return TOKEN_LABEL[p];
    if (KEY_LABEL[p]) return KEY_LABEL[p];
    return p.length === 1 ? p.toUpperCase() : p;
  });
  return out.join(isMac ? ' ' : ' + ');
}

// ── Validation ──────────────────────────────────────────────────────────────

// Combos the browser owns — we can't reliably preventDefault these, so we refuse
// to bind them and tell the user why.
const RESERVED = new Set([
  'mod+w', 'mod+t', 'mod+n', 'mod+q', 'mod+shift+t', 'mod+shift+n',
  'mod+shift+w', 'mod+l', 'mod+tab',
]);

export function isReserved(binding: string): boolean {
  return RESERVED.has(binding);
}

/** Returns the id of the command already using `binding`, ignoring `selfId`. */
export function findConflict(binding: string, selfId: string): string | null {
  for (const id in current) {
    if (id !== selfId && current[id] === binding) return id;
  }
  return null;
}
