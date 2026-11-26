import { useSyncExternalStore } from 'react';
import { getNoteKind } from './noteKind';

// Which status a freshly composed entry starts with.
//
// 'todo' (default): every new card lands in the GTD inbox as a task.
// 'note':           new cards are plain notes — no task chips, no date/skill.
//
// Read at submit time (not just at render) so the composer, the `[[` create-new
// stub and inline replies all agree without threading a prop through.

export type DefaultNoteStatus = 'todo' | 'note';

const LS_KEY = 'sn_default_status';

let value: DefaultNoteStatus = (() => {
  try { return localStorage.getItem(LS_KEY) === 'note' ? 'note' : 'todo'; }
  catch { return 'todo'; }
})();

const subs = new Set<() => void>();

export function getDefaultNoteStatus(): DefaultNoteStatus { return value; }

export function setDefaultNoteStatus(next: DefaultNoteStatus): void {
  value = next;
  try { localStorage.setItem(LS_KEY, next); } catch { /* ignore */ }
  subs.forEach(f => f());
}

function subscribe(fn: () => void): () => void {
  subs.add(fn);
  return () => { subs.delete(fn); };
}

/** React binding for the settings control. */
export function useDefaultNoteStatus(): DefaultNoteStatus {
  return useSyncExternalStore(subscribe, getDefaultNoteStatus, getDefaultNoteStatus);
}

/**
 * Status a new CHILD entry starts with — it inherits the parent's kind: a
 * subtask of a task is a task, a sub-note of a note is a note.
 *
 * The default-status preference deliberately does NOT apply here. That setting
 * answers "what is a new entry when there's nothing to inherit from"; once
 * there's a parent, the parent is better information than a global default.
 *
 * Takes the parent's properties (or any `{ status }`-shaped object) and goes
 * through getNoteKind, so legacy `kind='note'` / `status='none'` entries
 * inherit correctly too.
 *
 * Both child-creation paths — the inline reply on a card and the composer
 * inside a focused thread — must call this; they drifted apart when the rule
 * lived duplicated at each site.
 */
export function childNoteStatus(parentProps: any): DefaultNoteStatus {
  return getNoteKind(parentProps) === 'note' ? 'note' : 'todo';
}

/** Properties JSON for a brand-new note created outside the composer. */
export function defaultNotePropsJson(): string {
  return JSON.stringify({ type: 'sheaf', status: getDefaultNoteStatus(), date: '' });
}
