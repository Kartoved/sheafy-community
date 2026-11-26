import { describe, it, expect } from 'vitest';
import { noteToHtml, noteToPlainText } from '../../utils/noteClipboard';

const doc = (...content: any[]) => JSON.stringify({ type: 'doc', content });
const p = (...content: any[]) => ({ type: 'paragraph', content });
const t = (text: string, ...marks: string[]) => ({
  type: 'text',
  text,
  ...(marks.length ? { marks: marks.map(type => ({ type })) } : {}),
});

describe('noteToPlainText — Markdown', () => {
  it('keeps one line per block instead of flattening', () => {
    const ast = doc(p(t('первая')), p(t('вторая')));
    expect(noteToPlainText(ast)).toBe('первая\nвторая');
  });

  it('serializes inline marks', () => {
    const ast = doc(p(t('жирный', 'bold'), t(' и '), t('курсив', 'italic'), t(' и '), t('зачёркнутый', 'strike')));
    expect(noteToPlainText(ast)).toBe('**жирный** и *курсив* и ~~зачёркнутый~~');
  });

  it('puts code innermost so bold+code stays valid Markdown', () => {
    const ast = doc(p(t('x', 'bold', 'code')));
    expect(noteToPlainText(ast)).toBe('**`x`**');
  });

  it('serializes headings', () => {
    const ast = doc({ type: 'heading', attrs: { level: 3 }, content: [t('Заголовок')] });
    expect(noteToPlainText(ast)).toBe('### Заголовок');
  });

  it('serializes bullet lists', () => {
    const ast = doc({
      type: 'bulletList',
      content: [
        { type: 'listItem', content: [p(t('раз'))] },
        { type: 'listItem', content: [p(t('два'))] },
      ],
    });
    expect(noteToPlainText(ast)).toBe('- раз\n- два');
  });

  it('numbers ordered lists from their start attr', () => {
    const ast = doc({
      type: 'orderedList',
      attrs: { start: 3 },
      content: [
        { type: 'listItem', content: [p(t('третий'))] },
        { type: 'listItem', content: [p(t('четвёртый'))] },
      ],
    });
    expect(noteToPlainText(ast)).toBe('3. третий\n4. четвёртый');
  });

  it('indents a nested list under its parent item', () => {
    const ast = doc({
      type: 'bulletList',
      content: [
        {
          type: 'listItem',
          content: [
            p(t('родитель')),
            { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('ребёнок'))] }] },
          ],
        },
      ],
    });
    expect(noteToPlainText(ast)).toBe('- родитель\n  - ребёнок');
  });

  it('serializes task items with their state', () => {
    const ast = doc({
      type: 'taskList',
      content: [
        { type: 'taskItem', attrs: { state: 'done' }, content: [p(t('сделано'))] },
        { type: 'taskItem', attrs: { state: 'unchecked' }, content: [p(t('нет'))] },
        { type: 'taskItem', attrs: { state: 'cancelled' }, content: [p(t('отменено'))] },
      ],
    });
    expect(noteToPlainText(ast)).toBe('- [x] сделано\n- [ ] нет\n- [-] отменено');
  });

  it('reads the legacy checked attr when state is absent', () => {
    const ast = doc({
      type: 'taskList',
      content: [{ type: 'taskItem', attrs: { checked: true }, content: [p(t('старое'))] }],
    });
    expect(noteToPlainText(ast)).toBe('- [x] старое');
  });

  it('fences code blocks with their language', () => {
    const ast = doc({
      type: 'codeBlock',
      attrs: { language: 'ts' },
      content: [{ type: 'text', text: 'const a = 1;\nconst b = 2;' }],
    });
    expect(noteToPlainText(ast)).toBe('```ts\nconst a = 1;\nconst b = 2;\n```');
  });

  it('prefixes blockquote lines', () => {
    const ast = doc({ type: 'blockquote', content: [p(t('цитата'))] });
    expect(noteToPlainText(ast)).toBe('> цитата');
  });

  it('writes links as Markdown and keeps backlink text without the note:// href', () => {
    const external = doc(p({ ...t('сайт'), marks: [{ type: 'link', attrs: { href: 'https://example.com' } }] }));
    expect(noteToPlainText(external)).toBe('[сайт](https://example.com)');

    const internal = doc(p({ ...t('заметка'), marks: [{ type: 'link', attrs: { href: 'note://abc' } }] }));
    expect(noteToPlainText(internal)).toBe('заметка');
  });

  it('turns hardBreak into a newline', () => {
    const ast = doc(p(t('верх'), { type: 'hardBreak' }, t('низ')));
    expect(noteToPlainText(ast)).toBe('верх\nниз');
  });

  it('returns the raw string when content is not JSON', () => {
    expect(noteToPlainText('просто текст')).toBe('просто текст');
  });
});

describe('noteToHtml', () => {
  it('emits semantic tags for marks', () => {
    const ast = doc(p(t('ж', 'bold'), t('к', 'italic'), t('п', 'underline'), t('з', 'strike')));
    expect(noteToHtml(ast)).toBe('<p><strong>ж</strong><em>к</em><u>п</u><s>з</s></p>');
  });

  it('nests code inside bold', () => {
    expect(noteToHtml(doc(p(t('x', 'bold', 'code'))))).toBe('<p><strong><code>x</code></strong></p>');
  });

  it('emits lists and headings', () => {
    const ast = doc(
      { type: 'heading', attrs: { level: 1 }, content: [t('Тема')] },
      { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('пункт'))] }] },
    );
    expect(noteToHtml(ast)).toBe('<h1>Тема</h1><ul><li>пункт</li></ul>');
  });

  it('escapes HTML in text', () => {
    expect(noteToHtml(doc(p(t('<script>alert(1)</script>'))))).toBe(
      '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>',
    );
  });

  it('neutralizes a javascript: href', () => {
    const ast = doc(p({ ...t('клик'), marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }));
    expect(noteToHtml(ast)).toBe('<p><a href="#">клик</a></p>');
  });

  it('renders an empty paragraph as a blank line', () => {
    expect(noteToHtml(doc(p(t('a')), { type: 'paragraph' }, p(t('b'))))).toBe(
      '<p>a</p><p><br></p><p>b</p>',
    );
  });

  it('marks task state with ballot glyphs and strikes finished items', () => {
    const ast = doc({
      type: 'taskList',
      content: [
        { type: 'taskItem', attrs: { state: 'done' }, content: [p(t('готово'))] },
        { type: 'taskItem', attrs: { state: 'unchecked' }, content: [p(t('нет'))] },
      ],
    });
    const html = noteToHtml(ast);
    expect(html).toContain('<li>☑ <s>готово</s></li>');
    expect(html).toContain('<li>☐ нет</li>');
  });
});
