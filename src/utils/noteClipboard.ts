// Serialize a note's TipTap doc for the clipboard.
//
// Two flavours are written side by side:
//   text/html  — what Word / Google Docs / Notion / Slack paste as rich text
//   text/plain — Markdown, so plain-text targets (Telegram, a terminal, a
//                code editor) still show the structure instead of one flat blob
//
// Kept separate from `extractPlainText` in notesCache.ts: that one deliberately
// space-joins everything because it feeds search and tag matching, where line
// structure is noise.

import { safeHref } from './safeUrl';

type Node = any;

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const marksOf = (node: Node): string[] => (node.marks || []).map((m: any) => m.type);
const linkOf = (node: Node) => (node.marks || []).find((m: any) => m.type === 'link');

// Internal backlinks (`note://<id>`) mean nothing outside the app — copy the
// link text and drop the href rather than pasting a dead scheme.
const isInternalLink = (href: string) => href.startsWith('note://');

// ── HTML ────────────────────────────────────────────────────────────

function inlineHtml(node: Node): string {
  if (node.type === 'hardBreak') return '<br>';
  if (node.type !== 'text') return (node.content || []).map(inlineHtml).join('');

  const marks = marksOf(node);
  // `code` wraps innermost so bold/italic stay outside the code span.
  let out = esc(node.text || '');
  if (marks.includes('code')) out = `<code>${out}</code>`;

  const link = linkOf(node);
  const href: string = link?.attrs?.href || '';
  if (link && !isInternalLink(href)) out = `<a href="${esc(safeHref(href))}">${out}</a>`;

  if (marks.includes('bold')) out = `<strong>${out}</strong>`;
  if (marks.includes('italic')) out = `<em>${out}</em>`;
  if (marks.includes('strike')) out = `<s>${out}</s>`;
  if (marks.includes('underline')) out = `<u>${out}</u>`;
  return out;
}

const inlineChildrenHtml = (node: Node): string => (node.content || []).map(inlineHtml).join('');

// A list item's paragraphs are unwrapped — `<li><p>x</p></li>` makes Word and
// Docs insert a blank line inside every bullet.
const itemInnerHtml = (node: Node): string =>
  (node.content || [])
    .map((c: Node) => (c.type === 'paragraph' ? inlineChildrenHtml(c) : blockHtml(c)))
    .join('');

const TASK_MARK: Record<string, string> = { done: '☑', cancelled: '☒', unchecked: '☐' };

function taskState(node: Node): string {
  return node.attrs?.state || (node.attrs?.checked ? 'done' : 'unchecked');
}

function blockHtml(node: Node): string {
  const children = () => (node.content || []).map(blockHtml).join('');

  switch (node.type) {
    case 'paragraph':
      // Empty paragraph = a deliberate blank line; `<p></p>` collapses.
      return `<p>${inlineChildrenHtml(node) || '<br>'}</p>`;
    case 'heading': {
      const level = node.attrs?.level || 2;
      return `<h${level}>${inlineChildrenHtml(node)}</h${level}>`;
    }
    case 'bulletList':
      return `<ul>${children()}</ul>`;
    case 'orderedList':
      return `<ol>${children()}</ol>`;
    case 'listItem':
      return `<li>${itemInnerHtml(node)}</li>`;
    case 'taskList':
      // Real `<input type="checkbox">` survives almost nowhere on paste; a
      // ballot-box glyph does.
      return `<ul style="list-style:none;padding-left:1em">${children()}</ul>`;
    case 'taskItem': {
      const state = taskState(node);
      const inner = itemInnerHtml(node);
      const body = state === 'unchecked' ? inner : `<s>${inner}</s>`;
      return `<li>${TASK_MARK[state] || TASK_MARK.unchecked} ${body}</li>`;
    }
    case 'blockquote':
      return `<blockquote>${children()}</blockquote>`;
    case 'codeBlock': {
      const code = (node.content || []).map((c: Node) => c.text ?? '').join('');
      return `<pre><code>${esc(code)}</code></pre>`;
    }
    case 'attachment':
      // The src is a blob/data URL that dies with the session — name only.
      return `<p>[${esc(node.attrs?.name || 'файл')}]</p>`;
    case 'hardBreak':
      return '<br>';
    case 'text':
      return inlineHtml(node);
    default:
      return children();
  }
}

export function noteToHtml(content: string): string {
  const doc = parseDoc(content);
  if (!doc) return `<p>${esc(content)}</p>`;
  return (doc.content || []).map(blockHtml).join('');
}

// ── Markdown (text/plain) ───────────────────────────────────────────

function inlineMd(node: Node): string {
  if (node.type === 'hardBreak') return '\n';
  if (node.type !== 'text') return (node.content || []).map(inlineMd).join('');

  const marks = marksOf(node);
  const raw = node.text || '';
  // Inside a code span every other marker is literal, so wrap it first and
  // let bold/italic sit outside — `**\`x\`**`, never `` `**x**` ``.
  let out = marks.includes('code') ? `\`${raw}\`` : raw;

  const link = linkOf(node);
  const href: string = link?.attrs?.href || '';
  if (link && !isInternalLink(href)) out = `[${out}](${safeHref(href)})`;

  if (marks.includes('bold')) out = `**${out}**`;
  if (marks.includes('italic')) out = `*${out}*`;
  if (marks.includes('strike')) out = `~~${out}~~`;
  // No Markdown for underline — leave the text bare rather than inventing HTML.
  return out;
}

const inlineChildrenMd = (node: Node): string => (node.content || []).map(inlineMd).join('');

const TASK_MD: Record<string, string> = { done: '[x]', cancelled: '[-]', unchecked: '[ ]' };

// `pad` is the indent for the current nesting level; nested blocks under a list
// item get it prepended so the list stays a list when pasted.
function blockMd(node: Node, pad = ''): string[] {
  const lines: string[] = [];

  switch (node.type) {
    case 'paragraph':
      lines.push(pad + inlineChildrenMd(node));
      break;
    case 'heading':
      lines.push(pad + '#'.repeat(node.attrs?.level || 2) + ' ' + inlineChildrenMd(node));
      break;
    case 'bulletList':
    case 'orderedList':
    case 'taskList': {
      const ordered = node.type === 'orderedList';
      const start = ordered ? (node.attrs?.start ?? 1) : 1;
      (node.content || []).forEach((item: Node, i: number) => {
        const marker = ordered
          ? `${start + i}. `
          : item.type === 'taskItem'
            ? `- ${TASK_MD[taskState(item)] || TASK_MD.unchecked} `
            : '- ';
        lines.push(...itemMd(item, pad, marker));
      });
      break;
    }
    case 'blockquote':
      for (const child of node.content || []) {
        for (const line of blockMd(child, '')) lines.push(pad + '> ' + line);
      }
      break;
    case 'codeBlock': {
      const code = (node.content || []).map((c: Node) => c.text ?? '').join('');
      lines.push(pad + '```' + (node.attrs?.language || ''));
      for (const line of code.split('\n')) lines.push(pad + line);
      lines.push(pad + '```');
      break;
    }
    case 'attachment':
      lines.push(pad + `[${node.attrs?.name || 'файл'}]`);
      break;
    case 'text':
    case 'hardBreak':
      lines.push(pad + inlineMd(node));
      break;
    default:
      for (const child of node.content || []) lines.push(...blockMd(child, pad));
  }

  return lines;
}

// First line carries the bullet/number, continuation lines align under it.
function itemMd(item: Node, pad: string, marker: string): string[] {
  const contPad = pad + ' '.repeat(marker.length);
  const out: string[] = [];
  (item.content || []).forEach((child: Node, i: number) => {
    const childLines = blockMd(child, i === 0 ? '' : contPad);
    if (i === 0) {
      const [first = '', ...rest] = childLines;
      out.push(pad + marker + first);
      for (const line of rest) out.push(contPad + line);
    } else {
      out.push(...childLines);
    }
  });
  if (out.length === 0) out.push(pad + marker);
  return out;
}

export function noteToPlainText(content: string): string {
  const doc = parseDoc(content);
  if (!doc) return content;
  const lines: string[] = [];
  for (const node of doc.content || []) lines.push(...blockMd(node));
  return lines.join('\n').replace(/[ \t]+$/gm, '').trim();
}

function parseDoc(content: string): Node | null {
  try {
    const doc = JSON.parse(content);
    return doc && typeof doc === 'object' ? doc : null;
  } catch {
    return null;
  }
}

/**
 * Copy a note to the clipboard as rich text + Markdown fallback.
 * Falls back to plain text where `ClipboardItem` is unavailable or blocked.
 */
export async function copyNoteToClipboard(content: string): Promise<void> {
  const text = noteToPlainText(content);
  const html = noteToHtml(content);

  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' }),
        }),
      ]);
      return;
    } catch {
      // Fall through — Firefox pre-116 and some hardened configs reject write().
    }
  }
  await navigator.clipboard.writeText(text);
}
