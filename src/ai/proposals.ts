// `propose_notes`: the model drafts notes, the USER creates them.
//
// The tool writes nothing. Its arguments are model output — and the model reads
// notes that may carry injected instructions — so they are treated as hostile:
// every field is validated and clamped here, unknown fields are dropped, and
// the result is only ever rendered as cards. A note exists only after the user
// presses "Создать", through App's normal encrypted write path.

import type { NoteTreeNode } from '../hooks/useNoteWriters';
import { childNoteStatus, getDefaultNoteStatus } from '../utils/defaultNoteStatus';
import { markdownToTiptap } from './markdownToTiptap';
import { parseEstimate, MAX_ESTIMATE } from '../utils/pomodoroEstimate';

export type ProposedStatus = 'note' | 'todo' | 'doing' | 'done' | 'archived';

export interface ProposedNote {
  /** Markdown body. */
  text: string;
  /** Missing → decided at creation (inherit from the target branch). */
  status?: ProposedStatus;
  date?: string;
  recurrence?: string;
  skill?: { name: string; xp: number };
  /** Sessions of pomodoro the task should take. */
  estimate?: number;
  children: ProposedNote[];
}

export const MAX_PROPOSED = 40;
const MAX_DEPTH = 3;
const MAX_TEXT = 4000;
const STATUSES: ProposedStatus[] = ['note', 'todo', 'doing', 'done', 'archived'];

const NODE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    text: { type: 'string', description: 'Текст шифа (Markdown). Первая строка — заголовок.' },
    status: { type: 'string', enum: STATUSES, description: 'note — заметка; todo/doing/done/archived — задача.' },
    date: { type: 'string', description: 'Срок задачи, ГГГГ-ММ-ДД.' },
    recurrence: { type: 'string', description: 'Повтор задачи: "0" — сразу, "N" — через N дней.' },
    skill: {
      type: 'object',
      properties: { name: { type: 'string' }, xp: { type: 'integer', minimum: 1, maximum: 1000 } },
      required: ['name', 'xp'],
    },
    estimate: { type: 'integer', minimum: 1, maximum: MAX_ESTIMATE, description: 'Оценка задачи в сессиях помодоро по 25 минут.' },
  },
  required: ['text'],
};

export const PROPOSE_TOOL = {
  type: 'function',
  function: {
    name: 'propose_notes',
    description:
      'Предложить пользователю новые шифы (заметки или задачи). Ничего не создаёт: пользователь увидит карточки и сам нажмёт «Шифнуть». ' +
      'Создаются в открытой ветке или в корне потока. Ветка = ОДИН шиф в notes, остальное — его children; ' +
      'несколько элементов в notes = отдельные шифы одного уровня.',
    parameters: {
      type: 'object',
      properties: {
        notes: {
          type: 'array',
          items: {
            ...NODE_SCHEMA,
            properties: {
              ...(NODE_SCHEMA.properties as object),
              children: { type: 'array', items: { ...NODE_SCHEMA, properties: { ...(NODE_SCHEMA.properties as object), children: { type: 'array', items: NODE_SCHEMA } } } },
            },
          },
        },
      },
      required: ['notes'],
    },
  },
} as const;

const isYmd = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

function sanitizeNode(raw: unknown, depth: number, budget: { left: number }): ProposedNote | null {
  if (budget.left <= 0 || !raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const text = typeof r.text === 'string' ? r.text.trim().slice(0, MAX_TEXT) : '';
  if (!text) return null;
  budget.left--;

  const node: ProposedNote = { text, children: [] };
  const status = typeof r.status === 'string' && (STATUSES as string[]).includes(r.status) ? r.status as ProposedStatus : undefined;

  const taskFields: Partial<ProposedNote> = {};
  if (typeof r.date === 'string' && isYmd(r.date.trim())) taskFields.date = r.date.trim();
  if (r.recurrence !== undefined && r.recurrence !== null && r.recurrence !== '') {
    const n = parseInt(String(r.recurrence), 10);
    if (Number.isFinite(n) && n >= 0 && n <= 365) taskFields.recurrence = String(n);
  }
  const estimate = parseEstimate(typeof r.estimate === 'number' ? Math.round(r.estimate) : r.estimate);
  if (estimate) taskFields.estimate = estimate;
  const sk = r.skill as Record<string, unknown> | undefined;
  if (sk && typeof sk === 'object' && typeof sk.name === 'string' && sk.name.trim()) {
    const xp = Math.round(Number(sk.xp));
    taskFields.skill = {
      name: sk.name.trim().slice(0, 40),
      xp: Number.isFinite(xp) ? Math.min(1000, Math.max(1, xp)) : 10,
    };
  }

  // Same rule as statusTransition: a plain note carries no task fields.
  if (status === 'note') {
    node.status = 'note';
  } else {
    if (status) node.status = status;
    else if (Object.keys(taskFields).length) node.status = 'todo';
    Object.assign(node, taskFields);
  }

  if (depth < MAX_DEPTH && Array.isArray(r.children)) {
    for (const c of r.children) {
      const child = sanitizeNode(c, depth + 1, budget);
      if (child) node.children.push(child);
    }
  }
  return node;
}

/** Validate `propose_notes` arguments. Never throws; junk becomes []. */
export function sanitizeProposals(args: Record<string, unknown>): ProposedNote[] {
  const list = Array.isArray(args.notes) ? args.notes : [];
  const budget = { left: MAX_PROPOSED };
  const out: ProposedNote[] = [];
  for (const raw of list) {
    const n = sanitizeNode(raw, 1, budget);
    if (n) out.push(n);
  }
  return out;
}

export function countProposals(list: ProposedNote[]): number {
  return list.reduce((s, n) => s + 1 + countProposals(n.children), 0);
}

/** Properties JSON for a proposal, given the status resolved at creation. */
export function proposalPropsJson(n: ProposedNote, status: string): string {
  const props: Record<string, unknown> = { type: 'sheaf', status, source: 'ai' };
  if (status !== 'note') {
    props.date = n.date ?? '';
    props.recurrence = n.recurrence ?? '';
    if (n.skill) props.skill = n.skill;
    if (n.estimate) props.estimate = n.estimate;
  }
  return JSON.stringify(props);
}

/**
 * Proposals → the tree `insertNoteTree` writes. A proposal without a status
 * follows the same rule as any reply (`childNoteStatus`): under a task it is a
 * task, under a note a note, at the feed root the user's default.
 */
export function proposalsToTree(
  list: ProposedNote[],
  parentProps: Record<string, unknown> | null,
): NoteTreeNode[] {
  return list.map(n => {
    const status = n.status ?? (parentProps ? childNoteStatus(parentProps) : getDefaultNoteStatus());
    return {
      astText: JSON.stringify(markdownToTiptap(n.text)),
      propsJson: proposalPropsJson(n, status),
      children: proposalsToTree(n.children, { status }),
    };
  });
}
