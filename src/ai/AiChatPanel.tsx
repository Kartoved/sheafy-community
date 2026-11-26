// "Talk to this feed" — the AI chat panel (desktop drawer / mobile `chat` tab).
//
// Invariants (see THREAT_MODEL.md → "AI chat"):
//   - Reads only the active feed's notes, handed in by App. Never another feed.
//   - The agent cannot write. "Шифнуть" (save an answer) and "Создать" (create
//     notes the model proposed via `propose_notes`) are USER actions, through
//     App's normal encrypted insert path. Proposals go to the branch that was
//     open when they were made, captured at that moment.
//   - Opt-in per feed (`ai_feed:<id>` in user_settings): an unconnected feed
//     shows a connect screen and is never sent anywhere.
//   - One conversation per feed, in memory only: it never touches disk, so
//     there is no new plaintext store, and a reload wipes it (the UI says so).
//     A history is sent only with its own feed.
//   - Shared feeds are refused: their content belongs to other people too.
//   - Answers render via markdownToTiptap → TiptapRender: no remote images.
//
// The panel stays mounted while hidden so a conversation survives closing the
// drawer or switching mobile tabs.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Feed, Note } from '../db/hooks';
import { TiptapRender } from '../editor/TiptapViewer';
import { showToast } from '../components/Toast';
import { IconX } from '../components/icons';
import { useAiSettings } from './aiSettings';
import { useModels } from './useModels';
import { buildCorpus } from './feedCorpus';
import { planContext, estimateCost, runAgent, type ContextPlan, type Focus } from './agent';
import { markdownToTiptap } from './markdownToTiptap';
import { proposalsToTree } from './proposals';
import { ProposalCards, type ProposalItem } from './ProposalCards';
import type { NoteTreeNode } from '../hooks/useNoteWriters';
import type { Usage } from './openrouter';

interface Turn {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  status: 'streaming' | 'done' | 'error' | 'stopped';
  tools?: string[];
  usage?: Usage;
  error?: string;
  saved?: boolean;
  proposals?: ProposalItem[];
  /** Where proposals go: the branch open when they were made, or the root. */
  target?: Focus | null;
  creating?: boolean;
}

interface Props {
  /** Visible right now (desktop drawer open, or the mobile `chat` tab). */
  active: boolean;
  onClose: () => void;
  feed: Feed | null;
  notes: Note[];
  /** The note open in the feed (App's focused thread), or null at the root. */
  focusedNoteId: string | null;
  onSave: (astJson: string, propsJson: string) => Promise<void>;
  onCreateNotes: (parentId: string | null, nodes: NoteTreeNode[]) => Promise<number>;
  onOpenSettings: () => void;
}

/** Turns of history sent back to the model — bounds cost on long chats. */
const HISTORY_TURNS = 12;

const TOOL_LABELS: Record<string, string> = {
  search_notes: 'ищу',
  list_notes: 'листаю',
  get_branch: 'читаю ветку',
};

const EMPTY: Turn[] = [];

const EPHEMERAL_NOTE = 'Переписка живёт до перезапуска приложения — нужные ответы сохраняй кнопкой «Шифнуть ответ».';

const fmtUsd = (v: number) => (v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`);

export const AiChatPanel: React.FC<Props> = ({
  active, onClose, feed, notes, focusedNoteId, onSave, onCreateNotes, onOpenSettings,
}) => {
  const settings = useAiSettings();
  const { models, error: modelsError } = useModels(active);
  const modelInfo = useMemo(() => models.find(m => m.id === settings.model) ?? null, [models, settings.model]);

  const feedId = feed?.id ?? null;
  const chatKey = feedId ?? '';
  const shared = !!feed?.is_shared;
  const enabled = !!feedId && settings.enabledFeeds.has(feedId);

  // One conversation PER FEED, kept in memory only. Switching feeds shows that
  // feed's chat and leaves the others intact; a history is only ever sent along
  // with its own feed, so nothing crosses over. Nothing here reaches disk.
  const [chats, setChats] = useState<Record<string, Turn[]>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const aborts = useRef(new Map<string, AbortController>());
  const nextId = useRef(1);
  const scrollRef = useRef<HTMLDivElement>(null);

  const turns = chats[chatKey] ?? EMPTY;
  const input = drafts[chatKey] ?? '';
  const setInput = (v: string) => setDrafts(d => ({ ...d, [chatKey]: v }));
  const busy = turns.some(t => t.status === 'streaming');
  // Narrow the chat to the open branch. Focus and cost, not privacy — the
  // privacy boundary is the connected feed.
  const [branchOnly, setBranchOnly] = useState(false);
  const planOpts = useMemo(() => ({ focusId: focusedNoteId, branchOnly }), [focusedNoteId, branchOnly]);

  // Built only while visible and connected: rendering a big feed to Markdown is not free.
  const plan = useMemo<{ plan: ContextPlan | null; error: string | null }>(() => {
    if (!active || shared || !feed || !enabled) return { plan: null, error: null };
    try {
      return { plan: planContext(buildCorpus(notes, feedId), modelInfo, planOpts), error: null };
    } catch (err: any) {
      return { plan: null, error: String(err?.message ?? err) };
    }
  }, [active, shared, feed, feedId, enabled, notes, modelInfo, planOpts]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns]);

  const setTurns = (key: string, fn: (ts: Turn[]) => Turn[]) =>
    setChats(c => ({ ...c, [key]: fn(c[key] ?? EMPTY) }));
  const patch = (key: string, id: number, fn: (t: Turn) => Turn) =>
    setTurns(key, ts => ts.map(t => (t.id === id ? fn(t) : t)));

  const ask = useCallback(async (history: Turn[]) => {
    if (!feed || !enabled || !plan.plan || !settings.apiKey || !settings.model) return;
    // Captured now: if the user switches feeds mid-answer, the answer still
    // lands in the chat it was asked in.
    const key = chatKey;
    const id = nextId.current++;
    // Rebuild at send time so the answer sees notes written since the panel opened.
    const sendPlan = planContext(buildCorpus(notes, feedId), modelInfo, planOpts);
    setTurns(key, () => [...history, {
      id, role: 'assistant', text: '', status: 'streaming', tools: [], target: sendPlan.focus,
    }]);
    const ctrl = new AbortController();
    aborts.current.set(key, ctrl);
    try {
      const res = await runAgent({
        apiKey: settings.apiKey,
        model: settings.model,
        plan: sendPlan,
        feedName: feed.name,
        history: history
          .filter(t => t.status === 'done' || t.role === 'user')
          .slice(-HISTORY_TURNS)
          .map(t => ({ role: t.role, content: t.text })),
        signal: ctrl.signal,
        onEvent: e => {
          if (e.type === 'text') patch(key, id, t => ({ ...t, text: t.text + e.delta }));
          else if (e.type === 'proposal') {
            const fresh = e.notes.map(note => ({ note, created: false }));
            patch(key, id, t => ({ ...t, proposals: [...(t.proposals ?? []), ...fresh] }));
          } else patch(key, id, t => ({ ...t, tools: [...(t.tools ?? []), TOOL_LABELS[e.name] ?? e.name] }));
        },
      });
      patch(key, id, t => ({ ...t, text: res.text, status: 'done', usage: res.usage }));
    } catch (err: any) {
      if (ctrl.signal.aborted) patch(key, id, t => ({ ...t, status: 'stopped' }));
      else {
        // A backgrounded mobile tab kills the stream mid-flight — that lands
        // here as a network error; "Повторить" re-asks the same question.
        const msg = err?.name === 'TypeError'
          ? 'Нет связи с OpenRouter: пропала сеть, нужен VPN или приложение свернули.'
          : String(err?.message ?? err);
        patch(key, id, t => ({ ...t, status: 'error', error: msg }));
      }
    } finally {
      if (aborts.current.get(key) === ctrl) aborts.current.delete(key);
    }
  }, [feed, feedId, chatKey, enabled, notes, plan.plan, planOpts, modelInfo, settings.apiKey, settings.model]);

  const send = () => {
    const text = input.trim();
    if (!text || busy) return;
    setInput('');
    void ask([...turns, { id: nextId.current++, role: 'user', text, status: 'done' }]);
  };

  const retry = (assistantId: number) => {
    const idx = turns.findIndex(t => t.id === assistantId);
    if (idx > 0) void ask(turns.slice(0, idx));
  };

  const save = async (turn: Turn) => {
    const key = chatKey;
    try {
      await onSave(
        JSON.stringify(markdownToTiptap(turn.text)),
        JSON.stringify({ status: 'note', source: 'ai' }),
      );
      patch(key, turn.id, t => ({ ...t, saved: true }));
      showToast('Ответ сохранён в поток', 'success');
    } catch (err) {
      console.error('[ai] save failed', err);
      showToast('Не удалось сохранить ответ', 'error');
    }
  };

  const createProposals = async (turn: Turn, indexes: number[]) => {
    const key = chatKey;
    const items = turn.proposals ?? [];
    const chosen = indexes.map(i => items[i]).filter(it => it && !it.created);
    if (!chosen.length) return;
    // The branch open when the model proposed these — unless it has since been
    // deleted, in which case the feed root is the only honest place.
    const targetNote = turn.target ? notes.find(n => n.id === turn.target!.id && !n.is_deleted) : undefined;
    let parentProps: Record<string, unknown> | null = null;
    if (targetNote) {
      try { parentProps = JSON.parse(targetNote.properties || '{}'); } catch { parentProps = {}; }
    }
    patch(key, turn.id, t => ({ ...t, creating: true }));
    try {
      const count = await onCreateNotes(
        targetNote ? targetNote.id : null,
        proposalsToTree(chosen.map(it => it.note), parentProps),
      );
      patch(key, turn.id, t => ({
        ...t,
        creating: false,
        proposals: (t.proposals ?? []).map((it, i) => (indexes.includes(i) ? { ...it, created: true } : it)),
      }));
      showToast(
        turn.target && !targetNote
          ? `В потоке: ${count}. Ветки больше нет — положил в корень потока`
          : `В потоке: ${count}`,
        'success',
      );
    } catch (err) {
      console.error('[ai] create failed', err);
      patch(key, turn.id, t => ({ ...t, creating: false }));
      showToast('Не удалось создать шифы', 'error');
    }
  };

  const disconnect = async () => {
    if (!feedId) return;
    aborts.current.get(chatKey)?.abort();
    setTurns(chatKey, () => EMPTY);
    await settings.setFeedEnabled(feedId, false);
  };

  // ── Blocking states ──
  let blocker: React.ReactNode = null;
  if (!feed) blocker = 'Выбери поток.';
  else if (shared) blocker = 'AI-чат выключен для общих потоков: их содержимое принадлежит и другим участникам.';
  else if (settings.loaded && (!settings.apiKey || !settings.model)) {
    blocker = (
      <>
        <div style={{ marginBottom: 10 }}>
          Подключи свою модель: нужен ключ OpenRouter и выбор модели.
        </div>
        <button className="ai-chat-btn primary" onClick={onOpenSettings}>Открыть настройки</button>
      </>
    );
  } else if (settings.loaded && !enabled) {
    // Opt-in per feed: a private feed never reaches a model by accident.
    blocker = (
      <>
        <div style={{ marginBottom: 10 }}>
          AI не подключён к потоку «{feed.name}».
        </div>
        <div className="ai-chat-privacy" style={{ marginTop: 0, marginBottom: 12 }}>
          После подключения шифы этого потока будут уходить в OpenRouter
          {settings.model ? ` → ${settings.model}` : ''} — только когда ты задаёшь вопрос.
          Другие потоки это не затронет. Отключить можно в любой момент.
        </div>
        <button className="ai-chat-btn primary" onClick={() => void settings.setFeedEnabled(feed.id, true)}>
          Подключить к этому потоку
        </button>
      </>
    );
  } else if (plan.error) blocker = plan.error;

  const lastHistoryText = turns.map(t => t.text).join('\n');
  const cost = plan.plan ? estimateCost(plan.plan, lastHistoryText + input, modelInfo) : null;

  return (
    <aside className="ai-chat-panel" data-open={active ? 'true' : 'false'} aria-hidden={!active}>
      <header className="ai-chat-header">
        <div style={{ minWidth: 0 }}>
          <div className="ai-chat-title">Разговор с потоком</div>
          <div className="ai-chat-sub" title={settings.model}>
            {feed ? `«${feed.name}»` : '—'}{settings.model ? ` · ${modelInfo?.name ?? settings.model}` : ''}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 4 }}>
          {turns.length > 0 && !busy && (
            <button className="ai-chat-btn" onClick={() => setTurns(chatKey, () => EMPTY)} title="Начать заново">Сброс</button>
          )}
          {enabled && !shared && (
            <button className="ai-chat-btn" onClick={() => void disconnect()} title="Больше не отправлять этот поток в OpenRouter">
              Отключить
            </button>
          )}
          <button className="ai-chat-icon-btn ai-chat-close" onClick={onClose} aria-label="Закрыть"><IconX size={16} /></button>
        </div>
      </header>

      {blocker ? (
        <div className="ai-chat-empty">{blocker}</div>
      ) : (
        <>
          <div className="ai-chat-messages" ref={scrollRef}>
            {turns.length === 0 && (
              <div className="ai-chat-empty">
                <div>Спроси что-нибудь об этом потоке — например, «что я думал про X?» или «сведи открытые задачи».</div>
                <div className="ai-chat-privacy">
                  Шифы этого потока уйдут в OpenRouter{settings.model ? ` → ${settings.model}` : ''} вместе с вопросом.
                  Другие потоки модель не видит.
                </div>
                <div className="ai-chat-privacy">{EPHEMERAL_NOTE}</div>
              </div>
            )}
            {turns.length > 0 && <div className="ai-chat-ephemeral">{EPHEMERAL_NOTE}</div>}
            {turns.map(t => (
              <div key={t.id} className={`ai-chat-turn ${t.role}`}>
                {t.role === 'user' ? (
                  <div className="ai-chat-bubble user">{t.text}</div>
                ) : (
                  <div className="ai-chat-bubble assistant">
                    {t.tools && t.tools.length > 0 && (
                      <div className="ai-chat-tools">{t.tools.join(' · ')}…</div>
                    )}
                    {t.text
                      ? <div className="note-content"><TiptapRender astString={JSON.stringify(markdownToTiptap(t.text))} /></div>
                      : t.status === 'streaming' && <div className="ai-chat-typing">думаю…</div>}
                    {t.proposals && t.proposals.length > 0 && (
                      <ProposalCards
                        items={t.proposals}
                        targetTitle={t.target?.title ?? null}
                        busy={!!t.creating}
                        onCreate={idx => void createProposals(t, idx)}
                      />
                    )}
                    {t.status === 'error' && (
                      <div className="ai-chat-error">
                        {t.error}
                        <button className="ai-chat-btn" onClick={() => retry(t.id)}>Повторить</button>
                      </div>
                    )}
                    {t.status === 'stopped' && <div className="ai-chat-meta">остановлено</div>}
                    {t.status === 'done' && (
                      <div className="ai-chat-actions">
                        <button className="ai-chat-btn" disabled={t.saved} onClick={() => save(t)}>
                          {t.saved ? 'Ответ в потоке' : 'Шифнуть ответ'}
                        </button>
                        {t.usage && (
                          <span className="ai-chat-meta">
                            {t.usage.prompt_tokens + t.usage.completion_tokens} ток.
                            {typeof t.usage.cost === 'number' ? ` · ${fmtUsd(t.usage.cost)}` : ''}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="ai-chat-composer">
            {plan.plan?.focus && (
              <div className="ai-chat-scope" role="group" aria-label="Что видит модель">
                <button
                  className={`ai-chat-scope-btn${branchOnly ? '' : ' active'}`}
                  onClick={() => setBranchOnly(false)}
                >Весь поток</button>
                <button
                  className={`ai-chat-scope-btn${branchOnly ? ' active' : ''}`}
                  onClick={() => setBranchOnly(true)}
                  title={plan.plan.focus.title}
                >Ветка «{plan.plan.focus.title}»</button>
              </div>
            )}
            <textarea
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder="Вопрос по потоку…"
              rows={2}
            />
            <div className="ai-chat-composer-row">
              <span className="ai-chat-meta">
                {plan.plan && (plan.plan.mode === 'full'
                  ? (plan.plan.scope === 'branch' ? 'вся ветка в контексте' : 'весь поток в контексте')
                  : (plan.plan.scope === 'branch' ? 'поиск по ветке' : 'поиск по потоку'))}
                {plan.plan && ` · ~${plan.plan.feedTokens.toLocaleString('ru')} ток.`}
                {cost !== null && ` · ≈${fmtUsd(cost)} за вопрос`}
                {modelsError && ' · список моделей недоступен'}
              </span>
              {busy ? (
                <button className="ai-chat-btn" onClick={() => aborts.current.get(chatKey)?.abort()}>Стоп</button>
              ) : (
                <button className="ai-chat-btn primary" onClick={send} disabled={!input.trim()}>Спросить</button>
              )}
            </div>
          </div>
        </>
      )}
    </aside>
  );
};

export default AiChatPanel;
