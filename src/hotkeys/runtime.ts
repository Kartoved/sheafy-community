import { useEffect, useRef } from 'react';
import { eventToBinding, getKeymap } from './keymap';

// ── Command bus ───────────────────────────────────────────────────────────────
//
// Components register a handler for a command id while mounted; the global
// dispatcher looks the handler up by id and runs it. A command with no live
// handler (its owning component isn't mounted) simply does nothing — and we let
// the key event pass through untouched.

const handlers = new Map<string, () => void>();

export function runCommand(id: string): boolean {
  const fn = handlers.get(id);
  if (!fn) return false;
  fn();
  return true;
}

/** Register `fn` as the handler for `id` for as long as the component is mounted.
 *  The latest `fn` is always used (kept in a ref) so closures never go stale. */
export function useCommand(id: string, fn: () => void): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const wrapped = () => ref.current();
    handlers.set(id, wrapped);
    return () => { if (handlers.get(id) === wrapped) handlers.delete(id); };
  }, [id]);
}

// ── Global dispatcher ─────────────────────────────────────────────────────────

function isEditableTarget(el: EventTarget | null): boolean {
  const node = el as HTMLElement | null;
  if (!node || !node.tagName) return false;
  const tag = node.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (node.isContentEditable) return true;
  // TipTap / ProseMirror editing surface
  if (typeof node.closest === 'function' && node.closest('.ProseMirror')) return true;
  return false;
}

/** Mount once (in App): installs the window-level keydown listener that maps the
 *  current keymap onto registered command handlers. Suppressed while typing. */
export function useHotkeyDispatcher(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;            // mid-IME composition
      if (isEditableTarget(e.target)) return;
      const binding = eventToBinding(e);
      if (!binding) return;

      const km = getKeymap();
      let cmdId: string | null = null;
      for (const id in km) {
        if (km[id] === binding) { cmdId = id; break; }
      }
      if (!cmdId) return;

      // Only swallow the key if a handler is actually present, so unhandled
      // commands don't eat browser/native behaviour.
      if (runCommand(cmdId)) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
