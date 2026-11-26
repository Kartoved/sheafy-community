import { describe, it, expect, vi } from 'vitest';

vi.mock('../../utils/defaultNoteStatus', () => ({
  getDefaultNoteStatus: () => 'todo',
  childNoteStatus: (p: any) => (p?.status === 'note' ? 'note' : 'todo'),
}));

import { sanitizeProposals, proposalsToTree, MAX_PROPOSED, countProposals } from '../../ai/proposals';

describe('sanitizeProposals — model output is hostile input', () => {
  it('drops junk and unknown fields, never throws', () => {
    expect(sanitizeProposals({})).toEqual([]);
    expect(sanitizeProposals({ notes: 'nope' })).toEqual([]);
    expect(sanitizeProposals({ notes: [null, 5, { text: '   ' }, { nope: 1 }] })).toEqual([]);
    const [n] = sanitizeProposals({ notes: [{ text: 'ok', feed_id: 'other', parent_id: 'x', id: 'y' }] });
    expect(Object.keys(n).sort()).toEqual(['children', 'text']);
  });

  it('validates every task field', () => {
    const [n] = sanitizeProposals({ notes: [{
      text: 'x', status: 'deleted', date: '31.12.2026', recurrence: '-3',
      skill: { name: '  English  ', xp: 'много' },
    }] });
    expect(n).toEqual({ text: 'x', status: 'todo', skill: { name: 'English', xp: 10 }, children: [] });
  });

  it('a plain note carries no task fields', () => {
    const [n] = sanitizeProposals({ notes: [{ text: 'x', status: 'note', date: '2026-10-10', skill: { name: 'A', xp: 5 }, estimate: 2 }] });
    expect(n).toEqual({ text: 'x', status: 'note', children: [] });
  });

  it('accepts a sane estimate and drops the rest', () => {
    const [ok, junk, huge] = sanitizeProposals({ notes: [
      { text: 'a', estimate: 3 },
      { text: 'b', estimate: 'много' },
      { text: 'c', estimate: 500 },
    ] });
    expect(ok).toEqual({ text: 'a', status: 'todo', estimate: 3, children: [] });
    expect(junk).toEqual({ text: 'b', children: [] });
    expect(huge).toEqual({ text: 'c', children: [] });
    const [tree] = proposalsToTree([ok], null);
    expect(JSON.parse(tree.propsJson).estimate).toBe(3);
  });

  it('caps the total count and the nesting depth', () => {
    const many = sanitizeProposals({ notes: Array.from({ length: 100 }, (_, i) => ({ text: `n${i}` })) });
    expect(many).toHaveLength(MAX_PROPOSED);
    const deep = { text: '1', children: [{ text: '2', children: [{ text: '3', children: [{ text: '4' }] }] }] };
    expect(countProposals(sanitizeProposals({ notes: [deep] }))).toBe(3);
  });
});

describe('proposalsToTree', () => {
  it('renders Markdown to TipTap JSON and marks notes as AI-written', () => {
    const [t] = proposalsToTree(sanitizeProposals({ notes: [{ text: '**жирно**', status: 'todo', date: '2026-10-10' }] }), null);
    expect(JSON.parse(t.astText).type).toBe('doc');
    expect(t.astText).toContain('"bold"');
    expect(JSON.parse(t.propsJson)).toEqual({ type: 'sheaf', status: 'todo', source: 'ai', date: '2026-10-10', recurrence: '' });
  });

  it('a missing status inherits like a reply does', () => {
    const tree = proposalsToTree(sanitizeProposals({ notes: [{ text: 'a', children: [{ text: 'b' }] }] }), { status: 'note' });
    expect(JSON.parse(tree[0].propsJson).status).toBe('note');
    expect(JSON.parse(tree[0].children[0].propsJson).status).toBe('note');
  });
});
