// Cards for notes the model proposed (`propose_notes`). Nothing here writes:
// "Шифнуть" (the app's verb for creating a note) hands the proposal back to
// the panel, which creates it through App's encrypted write path. Text renders via markdownToTiptap → TiptapRender
// like any answer — no remote images.

import React from 'react';
import { TiptapRender } from '../editor/TiptapViewer';
import { markdownToTiptap } from './markdownToTiptap';
import { countProposals, type ProposedNote } from './proposals';

export interface ProposalItem {
  note: ProposedNote;
  created: boolean;
}

const STATUS_LABEL: Record<string, string> = {
  note: 'заметка', todo: 'надо', doing: 'делаю', done: 'готово', archived: 'неактуально',
};

const Chips: React.FC<{ n: ProposedNote }> = ({ n }) => {
  const chips: string[] = [];
  if (n.status) chips.push(STATUS_LABEL[n.status] ?? n.status);
  if (n.date) chips.push(`📅 ${n.date}`);
  if (n.skill) chips.push(`⚡ ${n.skill.name} · ${n.skill.xp} XP`);
  if (n.estimate) chips.push(`🍅 ${n.estimate}`);
  if (n.recurrence !== undefined) chips.push(n.recurrence === '0' ? '🔁 сразу' : `🔁 ${n.recurrence} дн.`);
  if (!chips.length) return null;
  return (
    <div className="ai-proposal-chips">
      {chips.map(c => <span key={c} className="ai-proposal-chip">{c}</span>)}
    </div>
  );
};

const Node: React.FC<{ n: ProposedNote; depth: number }> = ({ n, depth }) => (
  <div className={depth ? 'ai-proposal-child' : undefined}>
    <div className="note-content ai-proposal-text">
      <TiptapRender astString={JSON.stringify(markdownToTiptap(n.text))} />
    </div>
    <Chips n={n} />
    {n.children.map((c, i) => <Node key={i} n={c} depth={depth + 1} />)}
  </div>
);

interface Props {
  items: ProposalItem[];
  /** Where "Шифнуть" puts them — the branch open when they were proposed. */
  targetTitle: string | null;
  busy: boolean;
  onCreate: (indexes: number[]) => void;
}

export const ProposalCards: React.FC<Props> = ({ items, targetTitle, busy, onCreate }) => {
  const pending = items.map((it, i) => (it.created ? -1 : i)).filter(i => i >= 0);
  return (
    <div className="ai-proposals">
      <div className="ai-proposals-head">
        <span>
          Предложено: {countProposals(items.map(i => i.note))}
          {' → '}{targetTitle ? `в ветку «${targetTitle}»` : 'в корень потока'}
        </span>
        {pending.length > 1 && (
          <button className="ai-chat-btn primary" disabled={busy} onClick={() => onCreate(pending)}>
            Шифнуть всё
          </button>
        )}
      </div>
      {items.map((it, i) => (
        <div key={i} className={`ai-proposal${it.created ? ' created' : ''}`}>
          <Node n={it.note} depth={0} />
          <div className="ai-proposal-actions">
            {it.created
              ? <span className="ai-chat-meta">✓ в потоке</span>
              : (
                <button
                  className={`ai-chat-btn${pending.length === 1 ? ' primary' : ''}`}
                  disabled={busy}
                  onClick={() => onCreate([i])}
                >
                  Шифнуть{it.note.children.length ? ` (${countProposals([it.note])})` : ''}
                </button>
              )}
          </div>
        </div>
      ))}
    </div>
  );
};
