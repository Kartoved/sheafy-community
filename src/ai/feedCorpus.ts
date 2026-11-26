// What the AI chat can read: ONE feed, already decrypted, held in memory.
//
// The corpus is built from the notes App.tsx already loaded for the active feed
// (`useNotes(null, activeFeedId)`), so the agent has no database access of its
// own. That is the feed boundary, and it is structural: every tool below looks
// notes up in this map and nowhere else, so an id from another feed — say, in
// an old cross-feed `[[link]]` — resolves to "not found", never to its content.
//
// The agent is read-only. Nothing here writes; saving an answer as a note is a
// user action in the chat UI, through the normal encrypted write path.

import type { Note } from '../db/hooks';
import { parseEstimate } from '../utils/pomodoroEstimate';
import { extractTags } from '../db/notesCache';
import { tiptapToMarkdown } from '../utils/markdownExport';
import { getNoteKind } from '../utils/noteKind';

export interface CorpusNote {
  id: string;
  parentId: string | null;
  markdown: string;
  status: string;
  tags: string[];
  date: string | null;
  skill: { name: string; xp: number } | null;
  recurrence: string | null;
  estimate: number | null;
  completedAt: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface FeedCorpus {
  feedId: string | null;
  notes: Map<string, CorpusNote>;
  children: Map<string | null, string[]>;
  /** Newest first. */
  ordered: CorpusNote[];
}

const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function buildCorpus(source: readonly Note[], feedId: string | null): FeedCorpus {
  const notes = new Map<string, CorpusNote>();
  for (const n of source) {
    if (n.is_deleted) continue;
    let props: any = {};
    try { props = JSON.parse(n.properties || '{}'); } catch { /* malformed → defaults */ }
    let markdown = '';
    try { markdown = tiptapToMarkdown(n.content).trim(); } catch { markdown = ''; }
    notes.set(n.id, {
      id: n.id,
      parentId: n.parent_id,
      markdown,
      status: getNoteKind(props) === 'note' ? 'note' : (props.status || 'todo'),
      tags: extractTags(n.content),
      date: typeof props.date === 'string' && props.date ? props.date : null,
      skill: props.skill && typeof props.skill.name === 'string' && props.skill.name
        ? { name: props.skill.name, xp: Number(props.skill.xp) || 0 }
        : null,
      recurrence: typeof props.recurrence === 'string' && props.recurrence !== '' ? props.recurrence : null,
      estimate: parseEstimate(props.estimate),
      completedAt: typeof props.completed_at === 'string' && props.completed_at ? props.completed_at : null,
      createdAt: n.created_at,
      updatedAt: n.updated_at,
    });
  }
  const children = new Map<string | null, string[]>();
  for (const c of notes.values()) {
    // A parent outside the corpus makes the note a root here — it is never a
    // way to reach the parent.
    const key = c.parentId && notes.has(c.parentId) ? c.parentId : null;
    const list = children.get(key);
    if (list) list.push(c.id); else children.set(key, [c.id]);
  }
  for (const list of children.values()) {
    list.sort((a, b) => notes.get(a)!.createdAt - notes.get(b)!.createdAt);
  }
  const ordered = [...notes.values()].sort((a, b) => b.createdAt - a.createdAt);
  return { feedId, notes, children, ordered };
}

function header(n: CorpusNote): string {
  const bits = [n.status, `создано ${ymd(n.createdAt)}`];
  if (n.date) bits.push(`срок ${n.date}`);
  if (n.skill) bits.push(`скилл ${n.skill.name} ${n.skill.xp} XP`);
  if (n.recurrence !== null) bits.push(n.recurrence === '0' ? 'повтор сразу' : `повтор ${n.recurrence} дн.`);
  if (n.estimate) bits.push(`оценка ${n.estimate} сесс.`);
  if (n.completedAt) bits.push(`выполнено ${n.completedAt}`);
  return `[note:${n.id}] (${bits.join(', ')})`;
}

/** First non-empty line of a note, for titles and indexes. */
export function noteTitle(n: CorpusNote, max = 100): string {
  return firstLine(n, max);
}

/**
 * The corpus narrowed to one branch: the note and everything under it, with
 * the note as the only root. Used when the user scopes the chat to the open
 * branch — a subset of the feed corpus, so never wider than the feed.
 */
export function subCorpus(c: FeedCorpus, rootId: string): FeedCorpus | null {
  if (!c.notes.has(rootId)) return null;
  const notes = new Map<string, CorpusNote>();
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop()!;
    if (notes.has(id)) continue; // cycle guard
    const n = c.notes.get(id);
    if (!n) continue;
    notes.set(id, id === rootId ? { ...n, parentId: null } : n);
    stack.push(...(c.children.get(id) ?? []));
  }
  const children = new Map<string | null, string[]>([[null, [rootId]]]);
  for (const id of notes.keys()) {
    const kids = (c.children.get(id) ?? []).filter(k => notes.has(k));
    if (kids.length) children.set(id, kids);
  }
  const ordered = c.ordered.filter(n => notes.has(n.id)).map(n => notes.get(n.id)!);
  return { feedId: c.feedId, notes, children, ordered };
}

function firstLine(n: CorpusNote, max = 100): string {
  const line = n.markdown.split('\n').find(l => l.trim()) ?? '';
  return line.length > max ? line.slice(0, max) + '…' : line;
}

function indent(text: string, depth: number): string {
  if (depth === 0) return text;
  const pad = '  '.repeat(depth);
  return text.split('\n').map(l => (l ? pad + l : l)).join('\n');
}

function renderBranch(c: FeedCorpus, id: string, depth: number, out: string[], seen: Set<string>) {
  // `seen` is a cycle guard: CRDT merges can produce A.parent=B + B.parent=A.
  if (seen.has(id)) return;
  seen.add(id);
  const n = c.notes.get(id);
  if (!n) return;
  out.push(indent(`${header(n)}\n${n.markdown || '(пусто)'}`, depth));
  for (const kid of c.children.get(id) ?? []) renderBranch(c, kid, depth + 1, out, seen);
}

/** The whole feed as one document — used when it fits the model's context. */
export function corpusToMarkdown(c: FeedCorpus): string {
  const out: string[] = [];
  const seen = new Set<string>();
  const roots = [...(c.children.get(null) ?? [])].reverse(); // newest thread first
  for (const id of roots) renderBranch(c, id, 0, out, seen);
  return out.join('\n\n');
}

// Russian tokenizes at roughly 3 chars/token on current tokenizers, English ~4.
// Estimate on the pessimistic side so "fits" never overflows.
export const estimateTokens = (text: string) => Math.ceil(text.length / 3);

// ── Tools ────────────────────────────────────────────────────────────────

/** Cap on what one tool call returns, so one huge branch can't eat the context. */
export const TOOL_OUTPUT_LIMIT = 16_000;

function cap(text: string): string {
  if (text.length <= TOOL_OUTPUT_LIMIT) return text;
  return text.slice(0, TOOL_OUTPUT_LIMIT) + '\n…[обрезано — уточни запрос или открой отдельные шифы]';
}

export const FEED_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'search_notes',
      description: 'Полнотекстовый поиск по шифам текущего потока. Возвращает id, статус, дату и фрагмент.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Слова для поиска (регистр не важен).' },
          status: { type: 'string', enum: ['note', 'todo', 'doing', 'done', 'archived'] },
          limit: { type: 'integer', minimum: 1, maximum: 50 },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_notes',
      description: 'Список шифов текущего потока с фильтрами, от новых к старым (или наоборот).',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['note', 'todo', 'doing', 'done', 'archived'] },
          tag: { type: 'string', description: 'Тег, например #идея' },
          order: { type: 'string', enum: ['newest', 'oldest'] },
          limit: { type: 'integer', minimum: 1, maximum: 100 },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_branch',
      description: 'Полный текст шифа вместе со всеми ответами под ним (ветка).',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      },
    },
  },
] as const;

function words(q: string): string[] {
  return q.toLocaleLowerCase().split(/\s+/).map(w => w.replace(/^#/, '')).filter(Boolean);
}

function snippet(text: string, needle: string, radius = 120): string {
  const flat = text.replace(/\s+/g, ' ');
  const i = needle ? flat.toLocaleLowerCase().indexOf(needle) : -1;
  if (i < 0) return flat.length > radius * 2 ? flat.slice(0, radius * 2) + '…' : flat;
  const from = Math.max(0, i - radius);
  return (from > 0 ? '…' : '') + flat.slice(from, i + needle.length + radius) + (i + needle.length + radius < flat.length ? '…' : '');
}

const clampInt = (v: unknown, lo: number, hi: number, dflt: number) => {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : dflt;
  return Math.min(hi, Math.max(lo, n));
};

export function runFeedTool(c: FeedCorpus, name: string, args: Record<string, unknown>): string {
  switch (name) {
    case 'search_notes': {
      const ws = words(String(args.query ?? ''));
      if (ws.length === 0) return 'Пустой запрос.';
      const limit = clampInt(args.limit, 1, 50, 15);
      const status = typeof args.status === 'string' ? args.status : null;
      const scored: Array<{ n: CorpusNote; score: number }> = [];
      for (const n of c.ordered) {
        if (status && n.status !== status) continue;
        const hay = (n.markdown + ' ' + n.tags.join(' ')).toLocaleLowerCase();
        const score = ws.reduce((s, w) => s + (hay.includes(w) ? 1 : 0), 0);
        if (score > 0) scored.push({ n, score });
      }
      scored.sort((a, b) => b.score - a.score || b.n.createdAt - a.n.createdAt);
      if (scored.length === 0) return 'Ничего не найдено.';
      const top = scored.slice(0, limit);
      return cap(
        `Найдено ${scored.length}, показано ${top.length}:\n` +
        top.map(({ n }) => `${header(n)} ${snippet(n.markdown, ws[0])}`).join('\n'),
      );
    }
    case 'list_notes': {
      const limit = clampInt(args.limit, 1, 100, 30);
      const status = typeof args.status === 'string' ? args.status : null;
      const tag = typeof args.tag === 'string' && args.tag
        ? (args.tag.startsWith('#') ? args.tag : '#' + args.tag).toLocaleLowerCase()
        : null;
      let list = c.ordered.filter(n => (!status || n.status === status) && (!tag || n.tags.includes(tag)));
      if (args.order === 'oldest') list = [...list].reverse();
      if (list.length === 0) return 'Нет шифов под эти условия.';
      return cap(
        `Всего ${list.length}, показано ${Math.min(limit, list.length)}:\n` +
        list.slice(0, limit).map(n => `${header(n)} ${firstLine(n)}`).join('\n'),
      );
    }
    case 'get_branch': {
      const id = String(args.id ?? '').replace(/^note:(\/\/)?/, '');
      if (!c.notes.has(id)) return `Шифа ${id} нет в этом потоке.`;
      const out: string[] = [];
      renderBranch(c, id, 0, out, new Set());
      return cap(out.join('\n\n'));
    }
    default:
      return `Неизвестный инструмент: ${name}`;
  }
}
