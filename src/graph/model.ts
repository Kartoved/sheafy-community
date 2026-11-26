import type { Note } from '../db/hooks';

export type Relation = 'parent' | 'child' | 'incoming' | 'outgoing';
export const RELATION_LABEL: Record<Relation, string> = {
  parent: 'Родитель в ветке', child: 'Продолжение ветки',
  incoming: 'Ссылается сюда', outgoing: 'Ссылка из шифа',
};
export interface GraphIndex {
  notes: Map<string, Note>;
  children: Map<string, Set<string>>;
  incoming: Map<string, Set<string>>;
  outgoing: Map<string, Set<string>>;
}
export interface Neighbor { note: Note; relations: Relation[] }
export const PAGE_SIZE = 6;

/** Only actual editor links count, not text/code that happens to say note://. */
export function linkTargets(content: string): Set<string> {
  const ids = new Set<string>();
  if (!content.includes('note://')) return ids;
  try {
    const pending: any[] = [JSON.parse(content)];
    while (pending.length) {
      const node = pending.pop();
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node)) { for (const child of node) pending.push(child); continue; }
      for (const mark of Array.isArray(node.marks) ? node.marks : []) {
        const href = mark?.attrs?.href;
        if (mark?.type === 'link' && typeof href === 'string' && /^note:\/\/[a-zA-Z0-9_-]+$/.test(href)) ids.add(href.slice(7));
      }
      if (Array.isArray(node.content)) for (const child of node.content) pending.push(child);
      if (Array.isArray(node.children)) for (const child of node.children) pending.push(child);
    }
  } catch { /* Legacy plain text has no structured links. */ }
  return ids;
}

/** Runs only while the lazy graph is open. Reuses decrypted notes; no DB reads. */
export async function buildGraphIndex(notes: readonly Note[], feedId: string | null, signal: AbortSignal): Promise<GraphIndex> {
  const index: GraphIndex = { notes: new Map(), children: new Map(), incoming: new Map(), outgoing: new Map() };
  const add = (map: Map<string, Set<string>>, from: string, to: string) => {
    if (!map.has(from)) map.set(from, new Set());
    map.get(from)!.add(to);
  };
  let started = performance.now();
  const pause = async () => {
    signal.throwIfAborted();
    if (performance.now() - started < 6) return;
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    signal.throwIfAborted();
    started = performance.now();
  };
  for (const note of notes) {
    await pause();
    if (!note.is_deleted && (note.feed_id ?? null) === feedId) index.notes.set(note.id, note);
  }
  for (const note of index.notes.values()) {
    await pause();
    if (note.parent_id && note.parent_id !== note.id && index.notes.has(note.parent_id)) add(index.children, note.parent_id, note.id);
    for (const target of linkTargets(note.content)) {
      if (target === note.id || !index.notes.has(target)) continue;
      add(index.outgoing, note.id, target);
      add(index.incoming, target, note.id);
    }
  }
  signal.throwIfAborted();
  return index;
}

export function neighbors(index: GraphIndex, id: string, branches: boolean, links: boolean) {
  const found = new Map<string, Neighbor>();
  const add = (target: string, relation: Relation) => {
    const note = index.notes.get(target);
    if (!note || target === id) return;
    const item = found.get(target) || { note, relations: [] };
    item.relations.push(relation);
    found.set(target, item);
  };
  if (branches) {
    const parent = index.notes.get(id)?.parent_id;
    if (parent) add(parent, 'parent');
    for (const child of index.children.get(id) || []) add(child, 'child');
  }
  if (links) {
    for (const incoming of index.incoming.get(id) || []) add(incoming, 'incoming');
    for (const outgoing of index.outgoing.get(id) || []) add(outgoing, 'outgoing');
  }
  const left: Neighbor[] = [], right: Neighbor[] = [];
  for (const item of found.values()) {
    (item.relations.includes('parent') || item.relations.includes('incoming') ? left : right).push(item);
  }
  return { left, right, total: found.size };
}

/** Bound collapsed rendering, retaining formatting without loading attachments. */
export function cardContent(content: string, full: boolean): { ast: string; truncated: boolean } {
  let remaining = full ? Infinity : 650;
  let nodesLeft = full ? Infinity : 70;
  let truncated = false;
  const walk = (node: any): any => {
    if (!node || typeof node !== 'object') return null;
    if (remaining <= 0 || nodesLeft-- <= 0) { truncated = true; return null; }
    if (node.type === 'attachment' || node.type === 'image') {
      return { type: 'paragraph', content: [{ type: 'text', text: `Вложение: ${String(node.attrs?.name || 'изображение')}` }] };
    }
    if (node.type === 'text') {
      const text = String(node.text || '');
      const clipped = text.slice(0, remaining);
      remaining -= clipped.length;
      if (clipped.length < text.length) truncated = true;
      return { ...node, text: clipped || ' ' };
    }
    const children = node.content || node.children;
    return { ...node, ...(Array.isArray(children) ? { content: children.map(walk).filter(Boolean) } : {}) };
  };
  try {
    const doc = JSON.parse(content);
    const ast = walk(Array.isArray(doc) ? { type: 'doc', content: doc } : doc);
    return { ast: JSON.stringify(ast), truncated };
  } catch {
    const text = full ? content : content.slice(0, 650);
    return { ast: JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }), truncated: text.length < content.length };
  }
}
