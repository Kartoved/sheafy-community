import { describe, it, expect } from 'vitest';
import { markdownToTiptap } from '../../ai/markdownToTiptap';

const all = (node: any): any[] => [node, ...(node.content ?? []).flatMap(all)];
const types = (md: string) => all(markdownToTiptap(md)).map(n => n.type);
const links = (md: string) =>
  all(markdownToTiptap(md)).flatMap(n => (n.marks ?? []).filter((m: any) => m.type === 'link').map((m: any) => m.attrs.href));

describe('markdownToTiptap — exfiltration boundary', () => {
  it('never emits an image node; an image becomes its alt text', () => {
    const md = 'Смотри ![секрет](https://evil.example/?q=feed-contents)';
    expect(types(md)).not.toContain('image');
    expect(JSON.stringify(markdownToTiptap(md))).not.toContain('evil.example');
    expect(JSON.stringify(markdownToTiptap(md))).toContain('секрет');
  });

  it('keeps http(s) and note:// links, reduces other schemes to their label', () => {
    expect(links('[a](https://ok.example) [b](note://abc123)')).toEqual(['https://ok.example', 'note://abc123']);
    const bad = '[click](javascript:alert(1)) [d](data:text/html,x)';
    expect(links(bad)).toEqual([]);
    expect(JSON.stringify(markdownToTiptap(bad))).not.toContain('javascript:');
  });
});

describe('markdownToTiptap — structure', () => {
  it('converts the common blocks', () => {
    const t = types('# Заголовок\n\nтекст\n\n- раз\n- два\n\n1. один\n\n> цитата\n\n```ts\nconst x = 1\n```');
    for (const k of ['heading', 'paragraph', 'bulletList', 'orderedList', 'listItem', 'blockquote', 'codeBlock']) {
      expect(t).toContain(k);
    }
  });

  it('applies inline marks', () => {
    const marks = all(markdownToTiptap('**жирный** *курсив* `код` ~~зачёркнуто~~'))
      .flatMap(n => (n.marks ?? []).map((m: any) => m.type));
    expect(marks).toEqual(expect.arrayContaining(['bold', 'italic', 'code', 'strike']));
  });

  it('never produces an empty text node (ProseMirror rejects them)', () => {
    const texts = all(markdownToTiptap('**** `` [](https://x.y)\n\n#\n\n```\n```')).filter(n => n.type === 'text');
    expect(texts.every(n => n.text.length > 0)).toBe(true);
  });

  it('empty input is a valid empty doc', () => {
    expect(markdownToTiptap('')).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] });
  });
});
