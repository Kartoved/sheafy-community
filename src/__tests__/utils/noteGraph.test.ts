import { describe, expect, it } from 'vitest';
import type { Note } from '../../db/hooks';
import { buildGraphIndex, cardContent, linkTargets, neighbors } from '../../graph/model';

const doc = (text: string, href?: string) => JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text, ...(href ? { marks: [{ type: 'link', attrs: { href } }] } : {}) }] }] });
const n = (id: string, patch: Partial<Note> = {}) => ({ id, feed_id: 'f', parent_id: null, content: doc(id), is_deleted: 0, ...patch } as Note);
const build = (notes: Note[]) => buildGraphIndex(notes, 'f', new AbortController().signal);

describe('local note graph', () => {
  it('ignores lookalike text and only follows structured internal links', () => {
    expect([...linkTargets(doc('note://fake'))]).toEqual([]);
    expect([...linkTargets(doc('real', 'note://abc-1'))]).toEqual(['abc-1']);
    expect([...linkTargets(doc('external', 'https://example.org/note://fake'))]).toEqual([]);
    expect([...linkTargets('broken { note://fake')]).toEqual([]);
  });
  it('excludes deleted, missing, self and cross-feed targets and parents', async () => {
    const index = await build([
      n('root', { parent_id: 'other', content: doc('secret', 'note://other') }),
      n('other', { feed_id: 'private', content: doc('root', 'note://root') }),
      n('deleted', { is_deleted: 1, parent_id: 'root' }),
      n('child', { parent_id: 'root', content: doc('root', 'note://root') }),
      n('self', { parent_id: 'self', content: doc('self', 'note://self') }),
      n('broken', { content: doc('missing', 'note://missing') }),
    ]);
    expect(index.notes.has('other')).toBe(false);
    const result = neighbors(index, 'root', true, true);
    expect(result.total).toBe(1);
    expect(result.left[0].relations).toEqual(['child', 'incoming']);
    expect(neighbors(index, 'self', true, true).total).toBe(0);
    expect(neighbors(index, 'broken', true, true).total).toBe(0);
  });
  it('filters each relationship independently without duplicating cards', async () => {
    const index = await build([n('a'), n('b', { parent_id: 'a', content: doc('a', 'note://a') })]);
    expect(neighbors(index, 'b', true, true).left[0].relations).toEqual(['parent', 'outgoing']);
    expect(neighbors(index, 'b', false, true).right[0].relations).toEqual(['outgoing']);
    expect(neighbors(index, 'b', true, false).left[0].relations).toEqual(['parent']);
    expect(neighbors(index, 'b', false, false).total).toBe(0);
  });
  it('cancels indexing when the graph is closed', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(buildGraphIndex([n('a')], 'f', controller.signal)).rejects.toThrow();
  });
  it('bounds collapsed text and nodes, preserves full text and never renders media', () => {
    const text = 'Длинная мысль '.repeat(200);
    const small = cardContent(doc(text), false);
    expect(small.truncated).toBe(true);
    expect(small.ast.length).toBeLessThan(900);
    expect(cardContent(doc(text), true).ast).toContain(text);
    const image = JSON.stringify({ type: 'doc', content: [{ type: 'image', attrs: { src: 'https://example.org/private', name: 'Схема' } }] });
    const preview = cardContent(image, true);
    expect(preview.ast).not.toContain('https://');
    expect(preview.ast).toContain('Схема');
  });
});
