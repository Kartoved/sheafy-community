// @vitest-environment happy-dom

/**
 * AiChatPanel (src/ai/AiChatPanel.tsx) — the guarantees the UI owns:
 *  - shared feeds are refused outright (their content is other people's too);
 *  - without a key/model the user is sent to settings, nothing is sent;
 *  - a feed is opt-in: an unconnected feed shows a connect screen, not a chat;
 *  - one conversation per feed: switching away and back keeps it, and feed A's
 *    history never rides along into a question about feed B;
 *  - "Шифнуть" saves through the onSave App hands in, marked as an AI note.
 */

import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import type { Feed, Note } from '../../db/hooks';

const settings = {
  apiKey: 'sk-test', model: 'x/model', loaded: true,
  enabledFeeds: new Set<string>(['a', 'b']),
  setApiKey: vi.fn(), setModel: vi.fn(), setFeedEnabled: vi.fn().mockResolvedValue(undefined),
};
vi.mock('../../ai/aiSettings', () => ({ useAiSettings: () => settings }));
vi.mock('../../ai/useModels', () => ({ useModels: () => ({ models: [], error: null }) }));
vi.mock('../../components/Toast', () => ({ showToast: vi.fn() }));
vi.mock('../../editor/TiptapViewer', () => ({
  TiptapRender: ({ astString }: { astString: string }) => <div data-testid="tiptap-render">{astString}</div>,
}));

const runAgent = vi.fn();
vi.mock('../../ai/agent', async (orig) => ({
  ...(await orig<typeof import('../../ai/agent')>()),
  runAgent: (...a: unknown[]) => runAgent(...a),
}));

import { AiChatPanel } from '../../ai/AiChatPanel';

const feed = (id: string, over: Partial<Feed> = {}): Feed => ({
  id, name: `Лента ${id}`, avatar: null, color: '#000', encryption_key: 'k', key_index: 0,
  is_shared: 0, is_archived: 0, created_at: 0, ...over,
});

const note = (id: string, text: string, feedId: string, over: Partial<Note> = {}): Note => ({
  id, parent_id: null, author_id: 'me', sort_key: '1', view_mode: 'list', feed_id: feedId,
  content: JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }),
  properties: '{"status":"note"}', created_at: 1, updated_at: 1, is_deleted: 0, is_pinned: 0, depth: 0,
  ...over,
});

function renderPanel(props: Partial<React.ComponentProps<typeof AiChatPanel>> = {}) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  const onCreateNotes = vi.fn().mockResolvedValue(1);
  const onOpenSettings = vi.fn();
  const all: React.ComponentProps<typeof AiChatPanel> = {
    active: true, onClose: () => {}, feed: feed('a'), notes: [note('n1', 'кофе', 'a')],
    focusedNoteId: null, onSave, onCreateNotes, onOpenSettings, ...props,
  };
  const utils = render(<AiChatPanel {...all} />);
  return { ...utils, onSave, onCreateNotes, onOpenSettings, props: all };
}

async function ask(q: string) {
  fireEvent.change(screen.getByPlaceholderText('Вопрос по потоку…'), { target: { value: q } });
  await act(async () => { fireEvent.click(screen.getByText('Спросить')); });
}

beforeEach(() => {
  settings.apiKey = 'sk-test';
  settings.model = 'x/model';
  settings.enabledFeeds = new Set(['a', 'b']);
  settings.setFeedEnabled.mockClear();
  runAgent.mockReset();
  runAgent.mockResolvedValue({ text: 'Ответ про **кофе**', usage: { prompt_tokens: 1, completion_tokens: 1 } });
});

describe('AiChatPanel', () => {
  it('refuses a shared feed and never calls the model', () => {
    renderPanel({ feed: feed('s', { is_shared: 1 }) });
    expect(screen.getByText(/выключен для общих потоков/)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Вопрос по потоку…')).not.toBeInTheDocument();
    expect(runAgent).not.toHaveBeenCalled();
  });

  it('without a key, offers settings instead of a composer', () => {
    settings.apiKey = '';
    const { onOpenSettings } = renderPanel();
    fireEvent.click(screen.getByText('Открыть настройки'));
    expect(onOpenSettings).toHaveBeenCalled();
    expect(screen.queryByPlaceholderText('Вопрос по потоку…')).not.toBeInTheDocument();
  });

  it('sends only the active feed to the agent', async () => {
    renderPanel();
    await ask('что про кофе?');
    const run = runAgent.mock.calls[0][0];
    expect([...run.plan.corpus.notes.keys()]).toEqual(['n1']);
    expect(run.history).toEqual([{ role: 'user', content: 'что про кофе?' }]);
    expect(await screen.findByTestId('tiptap-render')).toHaveTextContent('кофе');
  });

  it('keeps one conversation per feed: switching away and back restores it', async () => {
    const { rerender, props } = renderPanel();
    await ask('вопрос в A');
    rerender(<AiChatPanel {...props} feed={feed('b')} notes={[note('m1', 'чай', 'b')]} />);
    expect(screen.queryByText('вопрос в A')).not.toBeInTheDocument();
    await ask('вопрос в B');
    // Feed A's question is not in the history sent with feed B's, nor its notes.
    const runB = runAgent.mock.calls[1][0];
    expect(runB.history).toEqual([{ role: 'user', content: 'вопрос в B' }]);
    expect([...runB.plan.corpus.notes.keys()]).toEqual(['m1']);

    rerender(<AiChatPanel {...props} />);
    expect(screen.getByText('вопрос в A')).toBeInTheDocument();
    expect(screen.queryByText('вопрос в B')).not.toBeInTheDocument();
  });

  it('an unconnected feed shows a connect screen and sends nothing', async () => {
    settings.enabledFeeds = new Set();
    renderPanel();
    expect(screen.queryByPlaceholderText('Вопрос по потоку…')).not.toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByText('Подключить к этому потоку')); });
    expect(settings.setFeedEnabled).toHaveBeenCalledWith('a', true);
    expect(runAgent).not.toHaveBeenCalled();
  });

  it('"Отключить" disconnects the feed and drops its chat', async () => {
    renderPanel();
    await ask('секрет');
    await act(async () => { fireEvent.click(screen.getByText('Отключить')); });
    expect(settings.setFeedEnabled).toHaveBeenCalledWith('a', false);
    expect(screen.queryByText('секрет')).not.toBeInTheDocument();
  });

  it('creates proposed notes in the branch that was open when they were proposed', async () => {
    runAgent.mockImplementationOnce(async ({ onEvent }: any) => {
      onEvent({ type: 'proposal', notes: [
        { text: 'Учить слова', children: [{ text: 'Глаголы', children: [] }] },
        { text: 'Смотреть сериал', status: 'note', children: [] },
      ] });
      return { text: 'Предложил', usage: { prompt_tokens: 1, completion_tokens: 1 } };
    });
    const notes = [note('eng', 'Английский', 'a', { properties: '{"status":"todo"}' })];
    const { onCreateNotes, rerender, props } = renderPanel({ notes, focusedNoteId: 'eng' });
    await ask('распиши план');
    // The user navigates away before pressing "Создать" — target stays 'eng'.
    rerender(<AiChatPanel {...props} focusedNoteId={null} />);
    expect(screen.getByText(/в ветку «Английский»/)).toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByText('Шифнуть (2)')); });
    const [parentId, tree] = onCreateNotes.mock.calls[0];
    expect(parentId).toBe('eng');
    // No status given → inherits from the parent like any reply: under a task, a task.
    expect(JSON.parse(tree[0].propsJson)).toMatchObject({ status: 'todo', source: 'ai' });
    expect(JSON.parse(tree[0].children[0].propsJson).status).toBe('todo');
    expect(screen.getByText('✓ в потоке')).toBeInTheDocument();
    // The answer itself stays saveable, under its own label.
    expect(screen.getByText('Шифнуть ответ')).toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByText('Шифнуть')); });
    expect(JSON.parse(onCreateNotes.mock.calls[1][1][0].propsJson).status).toBe('note');
  });

  it('the scope chip narrows what is sent to the open branch', async () => {
    const notes = [
      note('chess', 'Шахматы', 'a'),
      note('kid', 'Дебюты', 'a', { parent_id: 'chess' }),
      note('eng', 'Английский', 'a'),
    ];
    renderPanel({ notes, focusedNoteId: 'chess' });
    await ask('1');
    expect([...runAgent.mock.calls[0][0].plan.corpus.notes.keys()].sort()).toEqual(['chess', 'eng', 'kid']);
    fireEvent.click(screen.getByText('Ветка «Шахматы»'));
    await ask('2');
    expect([...runAgent.mock.calls[1][0].plan.corpus.notes.keys()].sort()).toEqual(['chess', 'kid']);
  });

  it('says the chat does not survive a restart', async () => {
    renderPanel();
    expect(screen.getByText(/до перезапуска приложения/)).toBeInTheDocument();
    await ask('?');
    expect(screen.getByText(/до перезапуска приложения/)).toBeInTheDocument();
  });

  it('"Шифнуть" saves the rendered answer as a note marked as AI-written', async () => {
    const { onSave } = renderPanel();
    await ask('?');
    await act(async () => { fireEvent.click(await screen.findByText('Шифнуть ответ')); });
    const [ast, props] = onSave.mock.calls[0];
    expect(JSON.parse(ast).type).toBe('doc');
    expect(ast).toContain('"bold"');
    expect(JSON.parse(props)).toEqual({ status: 'note', source: 'ai' });
    expect(screen.getByText('Ответ в потоке')).toBeInTheDocument();
  });

  it('shows an error with a retry that re-asks the same question', async () => {
    runAgent.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    renderPanel();
    await ask('повтори меня');
    expect(await screen.findByText(/Нет связи с OpenRouter/)).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByText('Повторить')); });
    expect(runAgent).toHaveBeenCalledTimes(2);
    expect(runAgent.mock.calls[1][0].history).toEqual([{ role: 'user', content: 'повтори меня' }]);
  });
});
