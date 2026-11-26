// Minimal OpenRouter client (OpenAI-compatible chat completions), browser-side.
//
// The request goes straight from this tab to openrouter.ai with the user's own
// key: there is no Sheafy server in the path. OpenRouter allows CORS for this,
// and COEP `require-corp` does not apply to a CORS-mode fetch.
//
// Privacy default: `provider.data_collection = 'deny'` restricts routing to
// providers that don't retain or train on prompts. Some models have no such
// provider; that surfaces as an error with a hint rather than silently
// widening the policy.

export const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; content: string; tool_call_id: string };

export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  /** USD, when OpenRouter reports it (usage accounting). */
  cost?: number;
}

export interface CompletionResult {
  content: string;
  toolCalls: ToolCall[];
  finishReason: string | null;
  usage: Usage | null;
}

export class OpenRouterError extends Error {
  constructor(message: string, readonly status: number | null) {
    super(message);
    this.name = 'OpenRouterError';
  }
}

function explain(status: number, raw: string): string {
  if (status === 401) return 'Ключ OpenRouter не принят — проверь его в настройках.';
  if (status === 402) return 'На счёте OpenRouter закончились кредиты.';
  if (status === 429) return 'OpenRouter ограничил частоту запросов — подожди немного.';
  if (/data policy|data_collection|No endpoints found/i.test(raw)) {
    return 'У этой модели нет провайдера, который не хранит запросы. Выбери другую модель.';
  }
  return raw || `OpenRouter ответил ошибкой ${status}.`;
}

/** Fold one streamed delta's tool-call fragments into the accumulator. */
export function mergeToolCallDeltas(acc: ToolCall[], deltas: any[]): void {
  for (const d of deltas) {
    const i: number = typeof d.index === 'number' ? d.index : acc.length;
    const cur = acc[i] ?? (acc[i] = { id: '', type: 'function', function: { name: '', arguments: '' } });
    if (d.id) cur.id = d.id;
    if (d.function?.name) cur.function.name += d.function.name;
    if (d.function?.arguments) cur.function.arguments += d.function.arguments;
  }
}

/**
 * Parse an SSE body into JSON events. OpenRouter interleaves `: comment`
 * keep-alives, which are skipped; `[DONE]` ends the stream.
 */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<any> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') return;
        if (!data) continue;
        try { yield JSON.parse(data); } catch { /* partial or junk line — skip */ }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export interface CompletionRequest {
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  tools?: readonly unknown[];
  signal?: AbortSignal;
  onText?: (delta: string) => void;
  fetchImpl?: typeof fetch;
}

export async function streamCompletion(req: CompletionRequest): Promise<CompletionResult> {
  const doFetch = req.fetchImpl ?? fetch;
  const res = await doFetch(`${OPENROUTER_BASE}/chat/completions`, {
    method: 'POST',
    signal: req.signal,
    headers: {
      Authorization: `Bearer ${req.apiKey}`,
      'Content-Type': 'application/json',
      'X-Title': 'Sheafy',
    },
    body: JSON.stringify({
      model: req.model,
      messages: req.messages,
      ...(req.tools && req.tools.length ? { tools: req.tools } : {}),
      stream: true,
      usage: { include: true },
      provider: { data_collection: 'deny' },
    }),
  });

  if (!res.ok || !res.body) {
    let raw = '';
    try {
      const j = await res.json();
      raw = j?.error?.message ?? '';
    } catch { /* non-JSON error body */ }
    throw new OpenRouterError(explain(res.status, raw), res.status);
  }

  let content = '';
  const toolCalls: ToolCall[] = [];
  let finishReason: string | null = null;
  let usage: Usage | null = null;

  for await (const ev of readSse(res.body)) {
    if (ev.error) {
      const code = typeof ev.error.code === 'number' ? ev.error.code : 0;
      throw new OpenRouterError(explain(code, String(ev.error.message ?? '')), code || null);
    }
    const choice = ev.choices?.[0];
    const delta = choice?.delta;
    if (delta?.content) {
      content += delta.content;
      req.onText?.(delta.content);
    }
    if (Array.isArray(delta?.tool_calls)) mergeToolCallDeltas(toolCalls, delta.tool_calls);
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    if (ev.usage) usage = ev.usage;
  }

  return { content, toolCalls: toolCalls.filter(Boolean), finishReason, usage };
}

// ── Models ───────────────────────────────────────────────────────────────

export interface ModelInfo {
  id: string;
  name: string;
  contextLength: number;
  /** USD per token. */
  promptPrice: number;
  completionPrice: number;
  supportsTools: boolean;
}

export async function fetchModels(fetchImpl: typeof fetch = fetch): Promise<ModelInfo[]> {
  const res = await fetchImpl(`${OPENROUTER_BASE}/models`);
  if (!res.ok) throw new OpenRouterError(`Не удалось загрузить список моделей (${res.status}).`, res.status);
  const j = await res.json();
  return (j?.data ?? [])
    .filter((m: any) => typeof m?.id === 'string')
    .map((m: any): ModelInfo => ({
      id: m.id,
      name: typeof m.name === 'string' ? m.name : m.id,
      contextLength: Number(m.context_length) || 0,
      promptPrice: Number(m.pricing?.prompt) || 0,
      completionPrice: Number(m.pricing?.completion) || 0,
      supportsTools: Array.isArray(m.supported_parameters) && m.supported_parameters.includes('tools'),
    }));
}
