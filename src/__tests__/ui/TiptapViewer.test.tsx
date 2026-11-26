// @vitest-environment happy-dom

/**
 * Read-view rendering (src/editor/TiptapViewer.tsx).
 *
 * The bug these guard: a blank line typed between paragraphs is an empty
 * paragraph node. Rendered as a bare <p></p> it has no line box, so it
 * collapsed to nothing in the read view while the editor still showed it —
 * ProseMirror pads empty paragraphs with a trailing <br>. Notes therefore lost
 * the shape the user gave them the moment they stopped editing.
 */

import '@testing-library/jest-dom';
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { TiptapRender } from '../../editor/TiptapViewer';

const para = (text?: string) =>
  text === undefined
    ? { type: 'paragraph' }
    : { type: 'paragraph', content: [{ type: 'text', text }] };

const doc = (...content: any[]) => JSON.stringify({ type: 'doc', content });

const paragraphs = (c: HTMLElement) => Array.from(c.querySelectorAll('p'));

describe('TiptapRender blank lines', () => {
  it('keeps a blank line between paragraphs', () => {
    const { container } = render(<TiptapRender astString={doc(para('первый'), para(), para('второй'))} />);

    const ps = paragraphs(container);
    expect(ps).toHaveLength(3);
    // The middle one is the blank line, and it must occupy a line rather than
    // collapse — a <br> is what gives an empty paragraph its height.
    expect(ps[1].querySelector('br')).not.toBeNull();
  });

  it('keeps several blank lines in a row', () => {
    const { container } = render(
      <TiptapRender astString={doc(para('до'), para(), para(), para(), para('после'))} />,
    );

    const ps = paragraphs(container);
    expect(ps).toHaveLength(5);
    expect(ps.slice(1, 4).every(p => p.querySelector('br') !== null)).toBe(true);
  });

  it('does not inject a break into paragraphs that have text', () => {
    const { container } = render(<TiptapRender astString={doc(para('есть текст'))} />);

    const [p] = paragraphs(container);
    expect(p).toHaveTextContent('есть текст');
    expect(p.querySelector('br')).toBeNull();
  });

  it('renders a paragraph with an empty content array as a blank line too', () => {
    // TipTap can serialise an untouched empty paragraph either way.
    const { container } = render(
      <TiptapRender astString={JSON.stringify({
        type: 'doc',
        content: [para('a'), { type: 'paragraph', content: [] }, para('b')],
      })} />,
    );

    const ps = paragraphs(container);
    expect(ps).toHaveLength(3);
    expect(ps[1].querySelector('br')).not.toBeNull();
  });

  it('preserves paragraph order and text', () => {
    const { container } = render(<TiptapRender astString={doc(para('раз'), para(), para('два'))} />);
    expect(container.textContent).toBe('раздва');
  });
});

describe('TiptapRender block structure', () => {
  it('renders headings as real heading elements', () => {
    const ast = doc({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Заголовок' }] });
    const { container } = render(<TiptapRender astString={ast} />);
    expect(container.querySelector('h2')).toHaveTextContent('Заголовок');
  });

  it('renders lists without inline spacing, leaving rhythm to the stylesheet', () => {
    const ast = doc({
      type: 'bulletList',
      content: [{ type: 'listItem', content: [para('пункт')] }],
    });
    const { container } = render(<TiptapRender astString={ast} />);

    const ul = container.querySelector('ul')!;
    expect(ul).not.toBeNull();
    // Inline styles silently outrank the stylesheet; block rhythm lives in CSS
    // so it can be tuned (and so .note-content rules actually apply).
    expect(ul.getAttribute('style')).toBeNull();
  });

  it('survives a malformed AST without throwing', () => {
    expect(() => render(<TiptapRender astString="not json" />)).not.toThrow();
  });
});
