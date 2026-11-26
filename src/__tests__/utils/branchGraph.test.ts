import { describe, expect, it } from 'vitest';
import type { Note } from '../../db/hooks';
import { buildGraphIndex } from '../../graph/model';
import { branchGraph } from '../../graph/branchGraph';
import { layoutBranch } from '../../graph/flowLayout';

const note = (id: string, parent_id: string | null = null, patch: Partial<Note> = {}) => ({ id, parent_id, feed_id: 'f', is_deleted: 0, content: '', ...patch } as Note);
const index = (notes: Note[]) => buildGraphIndex(notes, 'f', new AbortController().signal);

describe('complete radial branch graph', () => {
  it('includes one parent and all descendants without a page limit, with real parent edges', async () => {
    const notes = [note('root'), note('parent', 'root'), note('focus', 'parent'), note('unrelated', 'root'), note('foreign', 'focus', { feed_id: 'other' })];
    for (let i = 0; i < 50; i++) notes.push(note(`child-${i}`, 'focus'), note(`grandchild-${i}`, `child-${i}`));
    const graph = branchGraph(await index(notes), 'focus', true, false);
    expect(graph.nodes).toHaveLength(102);
    expect(graph.nodes.some(n => n.id === 'root' || n.id === 'unrelated' || n.id === 'foreign')).toBe(false);
    expect(graph.edges).toHaveLength(101);
    expect(graph.edges.find(e => e.target === 'grandchild-49')?.source).toBe('child-49');
    expect(graph.edges.some(e => e.source === 'child-0' && e.target === 'child-1')).toBe(false);
    const positions = layoutBranch(graph, 'focus');
    expect(positions.find(p => p.id === 'focus')).toEqual({ id: 'focus', x: 0, y: 0 });
    expect(positions.find(p => p.id === 'parent')!.x).toBeLessThan(0);
    for (const p of positions.filter(p => p.id.startsWith('child-'))) expect(p.x + 160).toBeGreaterThan(180);
    for (let i = 0; i < positions.length; i++) {
      for (let j = i + 1; j < positions.length; j++) {
        const a = positions[i], b = positions[j];
        const aw = a.id === 'focus' ? 360 : 320, ah = a.id === 'focus' ? 640 : 350;
        const bw = b.id === 'focus' ? 360 : 320, bh = b.id === 'focus' ? 640 : 350;
        expect(a.x + aw <= b.x || b.x + bw <= a.x || a.y + ah <= b.y || b.y + bh <= a.y).toBe(true);
      }
    }
    for (let i = 0; i < 50; i++) {
      const child = positions.find(p => p.id === `child-${i}`)!;
      const grandchild = positions.find(p => p.id === `grandchild-${i}`)!;
      expect(Math.hypot(grandchild.x, grandchild.y)).toBeGreaterThan(Math.hypot(child.x, child.y));
    }
  });
  it('shows only the direct parent of a leaf; moving to that parent reveals its own parent', async () => {
    const idx = await index([note('root'), note('grandparent', 'root'), note('parent', 'grandparent'), note('leaf', 'parent')]);
    const leaf = branchGraph(idx, 'leaf', true, false);
    expect(leaf.nodes.map(n => n.id)).toEqual(['leaf', 'parent']);
    expect(leaf.edges.map(e => [e.source, e.target])).toEqual([['parent', 'leaf']]);
    const up = branchGraph(idx, 'parent', true, false);
    expect(up.nodes.map(n => n.id)).toEqual(['parent', 'grandparent', 'leaf']);
    expect(up.nodes.filter(n => n.relations.includes('parent'))).toHaveLength(1);
  });
  it('keeps links independently filterable and excludes missing/deleted targets', async () => {
    const content = JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'link', marks: [{ type: 'link', attrs: { href: 'note://target' } }] }] }] });
    const idx = await index([note('focus', 'parent', { content }), note('parent'), note('target'), note('deleted', 'focus', { is_deleted: 1 })]);
    expect(branchGraph(idx, 'focus', false, false).nodes.map(n => n.id)).toEqual(['focus']);
    expect(branchGraph(idx, 'focus', false, true).nodes.map(n => n.id)).toEqual(['focus', 'target']);
    expect(branchGraph(idx, 'focus', true, false).nodes.map(n => n.id)).toEqual(['focus', 'parent']);
  });
  it('terminates on cycles and does not duplicate nodes', async () => {
    const graph = branchGraph(await index([note('a', 'b'), note('b', 'a')]), 'a', true, true);
    expect(graph.nodes).toHaveLength(2);
    expect(layoutBranch(graph, 'a')).toHaveLength(2);
  });
  it('leaves space for expanded cards without losing nodes', async () => {
    const graph = branchGraph(await index([note('focus'), ...Array.from({ length: 12 }, (_, i) => note(`child-${i}`, 'focus'))]), 'focus', true, false);
    const sizes = Object.fromEntries(graph.nodes.map(n => [n.id, { width: 360, height: 680 }]));
    const positions = layoutBranch(graph, 'focus', sizes);
    expect(positions).toHaveLength(13);
    for (let i = 0; i < positions.length; i++) for (let j = i + 1; j < positions.length; j++) {
      const a = positions[i], b = positions[j];
      expect(Math.abs(a.x - b.x) >= 360 || Math.abs(a.y - b.y) >= 680).toBe(true);
    }
  });
  it('packs a simple arm close to the card, rather than reserving a large circle', async () => {
    const graph = branchGraph(await index([note('focus'), note('child', 'focus')]), 'focus', true, false);
    const positions = layoutBranch(graph, 'focus');
    expect(positions.find(p => p.id === 'child')!.x).toBeGreaterThanOrEqual(360 + 24);
    expect(positions.find(p => p.id === 'child')!.x).toBeLessThan(450);
  });
});
