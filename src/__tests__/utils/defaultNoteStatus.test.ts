// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest';

const LS_KEY = 'sn_default_status';

// The module snapshots localStorage at import time, so each case needs a fresh
// module registry to exercise the initial read.
async function loadFresh() {
  vi.resetModules();
  return import('../../utils/defaultNoteStatus');
}

describe('defaultNoteStatus', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('defaults to todo when nothing is stored', async () => {
    const m = await loadFresh();
    expect(m.getDefaultNoteStatus()).toBe('todo');
  });

  it('restores a stored note preference', async () => {
    localStorage.setItem(LS_KEY, 'note');
    const m = await loadFresh();
    expect(m.getDefaultNoteStatus()).toBe('note');
  });

  it('falls back to todo on a garbage stored value', async () => {
    localStorage.setItem(LS_KEY, 'wat');
    const m = await loadFresh();
    expect(m.getDefaultNoteStatus()).toBe('todo');
  });

  it('persists and reflects a change immediately', async () => {
    const m = await loadFresh();
    m.setDefaultNoteStatus('note');
    expect(m.getDefaultNoteStatus()).toBe('note');
    expect(localStorage.getItem(LS_KEY)).toBe('note');
  });

  it('re-renders subscribed components when the preference changes', async () => {
    const m = await loadFresh();
    const { renderHook, act } = await import('@testing-library/react');

    const { result } = renderHook(() => m.useDefaultNoteStatus());
    expect(result.current).toBe('todo');

    act(() => { m.setDefaultNoteStatus('note'); });
    expect(result.current).toBe('note');
  });

  it('builds props JSON carrying the current default', async () => {
    const m = await loadFresh();
    expect(JSON.parse(m.defaultNotePropsJson())).toEqual({ type: 'sheaf', status: 'todo', date: '' });
    m.setDefaultNoteStatus('note');
    expect(JSON.parse(m.defaultNotePropsJson())).toEqual({ type: 'sheaf', status: 'note', date: '' });
  });
});

describe('childNoteStatus — inheritance', () => {
  beforeEach(() => { localStorage.clear(); });

  it('makes a child of a note a note', async () => {
    const m = await loadFresh();
    expect(m.childNoteStatus({ status: 'note' })).toBe('note');
  });

  it('makes a child of a task a todo, whatever the parent progress state', async () => {
    const m = await loadFresh();
    for (const status of ['todo', 'doing', 'done', 'archived']) {
      expect(m.childNoteStatus({ status })).toBe('todo');
    }
  });

  it('ignores the default-status preference entirely', async () => {
    // The regression: a reply to a todo became a plain note once the user set
    // the default to 'note'. A parent is better information than a global default.
    const m = await loadFresh();
    m.setDefaultNoteStatus('note');
    expect(m.childNoteStatus({ status: 'todo' })).toBe('todo');

    m.setDefaultNoteStatus('todo');
    expect(m.childNoteStatus({ status: 'note' })).toBe('note');
  });

  it('inherits correctly from legacy parents', async () => {
    const m = await loadFresh();
    expect(m.childNoteStatus({ kind: 'note' })).toBe('note');
    expect(m.childNoteStatus({ status: 'none' })).toBe('note');
    // status='none' but carrying task signals is a task
    expect(m.childNoteStatus({ status: 'none', date: '2026-01-01' })).toBe('todo');
    expect(m.childNoteStatus({ kind: 'task' })).toBe('todo');
  });

  it('treats an empty or broken parent as a note', async () => {
    const m = await loadFresh();
    expect(m.childNoteStatus({})).toBe('note');
    expect(m.childNoteStatus(null)).toBe('note');
  });
});
