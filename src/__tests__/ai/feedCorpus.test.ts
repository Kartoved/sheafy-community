import { describe, it, expect } from 'vitest';
import { buildCorpus, corpusToMarkdown, runFeedTool, TOOL_OUTPUT_LIMIT } from '../../ai/feedCorpus';
import { note } from './fixtures';

const corpus = () => buildCorpus([
  note('root1', 'Идея: приложение для чтения #идея'),
  note('kid1', 'Ответ про чтение', { parent_id: 'root1' }),
  note('task1', 'Купить молоко', { status: 'todo' }),
  note('gone', 'Удалённая заметка', { is_deleted: 1 }),
], 'feed-a');

describe('feed corpus — the feed boundary', () => {
  it('cannot reach a note that is not in the corpus, e.g. from another feed', () => {
    // An old cross-feed `[[link]]` hands the model an id; resolving it must
    // yield "not found", never content.
    expect(runFeedTool(corpus(), 'get_branch', { id: 'other-feed-note' })).toMatch(/нет в этом потоке/);
    expect(runFeedTool(corpus(), 'get_branch', { id: 'note://other-feed-note' })).toMatch(/нет в этом потоке/);
  });

  it('drops deleted notes', () => {
    const c = corpus();
    expect(c.notes.has('gone')).toBe(false);
    expect(runFeedTool(c, 'search_notes', { query: 'Удалённая' })).toBe('Ничего не найдено.');
  });

  it('a parent outside the corpus makes the note a root, not a way out', () => {
    const c = buildCorpus([note('orphan', 'Сирота', { parent_id: 'elsewhere' })], 'feed-a');
    expect(c.children.get(null)).toEqual(['orphan']);
    expect(corpusToMarkdown(c)).toContain('Сирота');
  });

  it('survives a parent cycle (CRDT can produce A→B→A)', () => {
    const c = buildCorpus([
      note('a', 'А', { parent_id: 'b' }),
      note('b', 'Б', { parent_id: 'a' }),
    ], 'feed-a');
    expect(runFeedTool(c, 'get_branch', { id: 'a' })).toContain('Б');
  });
});

describe('feed tools', () => {
  it('get_branch returns the note with its replies, labelled by id', () => {
    const out = runFeedTool(corpus(), 'get_branch', { id: 'root1' });
    expect(out).toContain('[note:root1]');
    expect(out).toContain('Ответ про чтение');
  });

  it('search_notes is case-insensitive and filters by status', () => {
    expect(runFeedTool(corpus(), 'search_notes', { query: 'ЧТЕНИЯ' })).toContain('root1');
    const todos = runFeedTool(corpus(), 'search_notes', { query: 'молоко', status: 'note' });
    expect(todos).toBe('Ничего не найдено.');
  });

  it('list_notes filters by tag with or without the #', () => {
    expect(runFeedTool(corpus(), 'list_notes', { tag: 'идея' })).toContain('root1');
    expect(runFeedTool(corpus(), 'list_notes', { tag: '#идея' })).not.toContain('task1');
  });

  it('caps tool output', () => {
    const big = buildCorpus([note('big', 'x'.repeat(TOOL_OUTPUT_LIMIT * 2))], 'feed-a');
    expect(runFeedTool(big, 'get_branch', { id: 'big' }).length).toBeLessThan(TOOL_OUTPUT_LIMIT + 200);
  });

  it('unknown tools are reported, not thrown', () => {
    expect(runFeedTool(corpus(), 'delete_note', { id: 'root1' })).toMatch(/Неизвестный инструмент/);
  });
});

describe('note labels carry every task property', () => {
  it('skill, XP, due date, recurrence and completion date are visible to the model', () => {
    const c = buildCorpus([note('t', 'Учить слова', {
      properties: JSON.stringify({
        status: 'done', date: '2026-10-05', recurrence: '1',
        skill: { name: 'English', xp: 20 }, completed_at: '2026-10-03',
      }),
    })], 'feed-a');
    const md = corpusToMarkdown(c);
    expect(md).toContain('done');
    expect(md).toContain('срок 2026-10-05');
    expect(md).toContain('скилл English 20 XP');
    expect(md).toContain('повтор 1 дн.');
    expect(md).toContain('выполнено 2026-10-03');
  });
});

describe('corpusToMarkdown', () => {
  it('renders every thread with ids so the model can cite them', () => {
    const md = corpusToMarkdown(corpus());
    expect(md).toContain('[note:root1] (note,');
    expect(md).toContain('[note:task1] (todo,');
    expect(md).toContain('  [note:kid1]'); // reply indented under its parent
  });
});
