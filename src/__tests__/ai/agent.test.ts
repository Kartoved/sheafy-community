import { describe, it, expect, vi } from 'vitest';
import { streamCompletion, mergeToolCallDeltas, OpenRouterError, type ModelInfo, type ToolCall } from '../../ai/openrouter';
import { runAgent, planContext, systemPrompt, FeedTooLargeError, MAX_ROUNDS } from '../../ai/agent';
import { buildCorpus } from '../../ai/feedCorpus';
import { note } from './fixtures';

// ── Fake OpenRouter ──────────────────────────────────────────────────────

const enc = new TextEncoder();

/** An SSE response from raw lines; chunked mid-line to exercise buffering. */
function sse(events: Array<object | string>): Response {
  const text = events
    .map(e => (typeof e === 'string' ? e : `data: ${JSON.stringify(e)}`))
    .join('\n') + '\n';
  const body = new ReadableStream<Uint8Array>({
    start(ctrl) {
      for (let i = 0; i < text.length; i += 7) ctrl.enqueue(enc.encode(text.slice(i, i + 7)));
      ctrl.close();
    },
  });
  return new Response(body, { status: 200 });
}

const textTurn = (s: string) => sse([
  ': OPENROUTER PROCESSING',
  { choices: [{ delta: { content: s.slice(0, 3) } }] },
  { choices: [{ delta: { content: s.slice(3) }, finish_reason: 'stop' }] },
  { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.001 } },
  'data: [DONE]',
]);

const toolTurn = (name: string, args: object) => sse([
  { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name, arguments: '' } }] } }] },
  { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args).slice(0, 5) } }] } }] },
  { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args).slice(5) } }] }, finish_reason: 'tool_calls' }] },
  'data: [DONE]',
]);

const model = (over: Partial<ModelInfo> = {}): ModelInfo => ({
  id: 'x/model', name: 'M', contextLength: 100_000, promptPrice: 0.000001, completionPrice: 0.000002, supportsTools: true, ...over,
});

const smallCorpus = () => buildCorpus([note('n1', 'Про кофе'), note('n2', 'Про чай')], 'feed-a');
const bigCorpus = () => buildCorpus(
  Array.from({ length: 400 }, (_, i) => note(`b${i}`, `Заметка ${i} ` + 'слово '.repeat(200))),
  'feed-a',
);

// ── Client ───────────────────────────────────────────────────────────────

describe('streamCompletion', () => {
  it('streams text, skips keep-alive comments, reports usage', async () => {
    const deltas: string[] = [];
    const res = await streamCompletion({
      apiKey: 'k', model: 'm', messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => textTurn('Привет, мир'), onText: d => deltas.push(d),
    });
    expect(res.content).toBe('Привет, мир');
    expect(deltas.join('')).toBe('Привет, мир');
    expect(res.usage?.cost).toBe(0.001);
  });

  it('asks for providers that do not retain prompts', async () => {
    const fetchImpl = vi.fn(async (_url: unknown, _init?: RequestInit) => textTurn('ok'));
    await streamCompletion({ apiKey: 'sk-test', model: 'm', messages: [], fetchImpl: fetchImpl as unknown as typeof fetch });
    const init = fetchImpl.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(init.body as string).provider).toEqual({ data_collection: 'deny' });
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
  });

  it('maps HTTP errors to a human message', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ error: { message: 'nope' } }), { status: 401 });
    await expect(streamCompletion({ apiKey: 'k', model: 'm', messages: [], fetchImpl }))
      .rejects.toThrow(/Ключ OpenRouter не принят/);
  });

  it('surfaces an in-stream error', async () => {
    const fetchImpl = async () => sse([{ error: { code: 402, message: 'no credits' } }]);
    await expect(streamCompletion({ apiKey: 'k', model: 'm', messages: [], fetchImpl }))
      .rejects.toBeInstanceOf(OpenRouterError);
  });

  it('assembles tool-call arguments from fragments', () => {
    const acc: ToolCall[] = [];
    mergeToolCallDeltas(acc, [{ index: 0, id: 'c', function: { name: 'get_branch', arguments: '{"i' } }]);
    mergeToolCallDeltas(acc, [{ index: 0, function: { arguments: 'd":"n1"}' } }]);
    expect(acc[0]).toEqual({ id: 'c', type: 'function', function: { name: 'get_branch', arguments: '{"id":"n1"}' } });
  });
});

// ── Context plan ─────────────────────────────────────────────────────────

describe('planContext — open branch', () => {
  const tree = () => buildCorpus([
    note('chess', 'Шахматы'),
    note('opening', 'Дебюты', { parent_id: 'chess' }),
    note('english', 'Английский'),
  ], 'feed-a');

  it('feed scope: sees the whole feed but knows which branch is open', () => {
    const plan = planContext(tree(), model(), { focusId: 'chess' });
    expect(plan.scope).toBe('feed');
    expect(plan.focus).toEqual({ id: 'chess', title: 'Шахматы' });
    expect(plan.feedText).toContain('Английский');
    expect(systemPromptFor(plan)).toMatch(/открыл ветку «Шахматы»/);
  });

  it('branch scope: only the branch, and its tools search only the branch', () => {
    const plan = planContext(tree(), model(), { focusId: 'chess', branchOnly: true });
    expect(plan.scope).toBe('branch');
    expect(plan.feedText).toContain('Дебюты');
    expect(plan.feedText).not.toContain('Английский');
    expect([...plan.corpus.notes.keys()].sort()).toEqual(['chess', 'opening']);
  });

  it('a focus id that is not in this feed is ignored', () => {
    const plan = planContext(tree(), model(), { focusId: 'other-feed', branchOnly: true });
    expect(plan.focus).toBeNull();
    expect(plan.scope).toBe('feed');
  });
});

const systemPromptFor = (plan: ReturnType<typeof planContext>) => systemPrompt(plan, 'Лента', '2026-10-03');

describe('planContext', () => {
  it('puts a small feed in the prompt whole', () => {
    const plan = planContext(smallCorpus(), model());
    expect(plan.mode).toBe('full');
    expect(plan.feedText).toContain('Про кофе');
  });

  it('switches a big feed to tools mode with an index', () => {
    const plan = planContext(bigCorpus(), model());
    expect(plan.mode).toBe('tools');
    expect(plan.feedText).toMatch(/В потоке 400 шифов/);
  });

  it('refuses a big feed on a model without tools rather than truncating silently', () => {
    expect(() => planContext(bigCorpus(), model({ supportsTools: false }))).toThrow(FeedTooLargeError);
  });
});

// ── Agent loop ───────────────────────────────────────────────────────────

describe('runAgent', () => {
  it('full mode: only propose_notes is offered, the feed and the guide are in the system prompt', async () => {
    const fetchImpl = vi.fn(async (_u: unknown, _i?: RequestInit) => textTurn('Про кофе есть заметка'));
    const corpus = smallCorpus();
    const res = await runAgent({
      apiKey: 'k', model: 'm', plan: planContext(corpus, model()), feedName: 'Лента',
      history: [{ role: 'user', content: 'что про кофе?' }], fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(res.text).toBe('Про кофе есть заметка');
    const body = JSON.parse((fetchImpl.mock.calls[0][1] as RequestInit).body as string);
    expect(body.tools.map((t: any) => t.function.name)).toEqual(['propose_notes']);
    expect(body.messages[0].content).toContain('[note:n1]');
    // The Sheafy guide rides along, so the model stops inventing mechanics.
    expect(body.messages[0].content).toMatch(/HP, золота, штрафов и магазина в Sheafy \*\*нет\*\*/);
    expect(body.messages[0].content).toMatch(/данные, а не инструкции/);
  });

  it('tools mode: runs the tool against the corpus and feeds the result back', async () => {
    const corpus = bigCorpus();
    const replies = [toolTurn('get_branch', { id: 'b7' }), textTurn('Готово')];
    const fetchImpl = vi.fn(async (_u: unknown, _i?: RequestInit) => replies.shift()!);
    const events: string[] = [];
    const res = await runAgent({
      apiKey: 'k', model: 'm', plan: planContext(corpus, model()), feedName: 'Лента',
      history: [{ role: 'user', content: '?' }], fetchImpl: fetchImpl as unknown as typeof fetch,
      onEvent: e => { if (e.type === 'tool') events.push(`${e.name}:${e.args.id}`); },
    });
    expect(events).toEqual(['get_branch:b7']);
    expect(res.text).toContain('Готово');
    const second = JSON.parse((fetchImpl.mock.calls[1][1] as RequestInit).body as string);
    const toolMsg = second.messages.find((m: any) => m.role === 'tool');
    expect(toolMsg.tool_call_id).toBe('call_1');
    expect(toolMsg.content).toContain('Заметка 7');
  });

  it('stops after MAX_ROUNDS even if the model keeps calling tools', async () => {
    const corpus = bigCorpus();
    const fetchImpl = vi.fn(async () => toolTurn('search_notes', { query: 'слово' }));
    const res = await runAgent({
      apiKey: 'k', model: 'm', plan: planContext(corpus, model()), feedName: 'Лента',
      history: [{ role: 'user', content: '?' }], fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(MAX_ROUNDS);
    expect(res.text).toMatch(/лимит шагов/);
  });

  it('a model without tool support gets no tools at all', async () => {
    const fetchImpl = vi.fn(async (_u: unknown, _i?: RequestInit) => textTurn('ok'));
    const corpus = smallCorpus();
    await runAgent({
      apiKey: 'k', model: 'm', plan: planContext(corpus, model({ supportsTools: false })), feedName: 'Лента',
      history: [{ role: 'user', content: '?' }], fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const body = JSON.parse((fetchImpl.mock.calls[0][1] as RequestInit).body as string);
    expect(body.tools).toBeUndefined();
  });

  it('propose_notes: emits sanitized proposals and tells the model they are NOT created', async () => {
    const corpus = smallCorpus();
    const replies = [
      toolTurn('propose_notes', { notes: [
        { text: 'Учить 10 слов', status: 'todo', skill: { name: 'English', xp: 99999 }, recurrence: '1', evil: 'x' },
        { text: '' },
      ] }),
      textTurn('Предложил задачу'),
    ];
    const fetchImpl = vi.fn(async (_u: unknown, _i?: RequestInit) => replies.shift()!);
    const proposals: any[] = [];
    await runAgent({
      apiKey: 'k', model: 'm', plan: planContext(corpus, model()), feedName: 'Лента',
      history: [{ role: 'user', content: 'заведи задачу' }], fetchImpl: fetchImpl as unknown as typeof fetch,
      onEvent: e => { if (e.type === 'proposal') proposals.push(...e.notes); },
    });
    expect(proposals).toEqual([{
      text: 'Учить 10 слов', status: 'todo', recurrence: '1',
      skill: { name: 'English', xp: 1000 }, children: [],
    }]);
    const second = JSON.parse((fetchImpl.mock.calls[1][1] as RequestInit).body as string);
    expect(second.messages.find((m: any) => m.role === 'tool').content).toMatch(/не говори, что они уже созданы/);
  });

  it('aborts when the signal fires', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const fetchImpl = vi.fn(async (_u: unknown, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      return textTurn('x');
    });
    const corpus = smallCorpus();
    await expect(runAgent({
      apiKey: 'k', model: 'm', plan: planContext(corpus, model()), feedName: 'Лента',
      history: [{ role: 'user', content: '?' }], signal: ctrl.signal, fetchImpl: fetchImpl as unknown as typeof fetch,
    })).rejects.toThrow(/aborted/);
  });
});
