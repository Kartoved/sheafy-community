import type { GraphIndex, Relation } from './model';

export interface BranchNode { id: string; relations: Relation[] }
export interface BranchEdge { id: string; source: string; target: string; kind: 'branch' | 'link' }
export interface BranchGraph { nodes: BranchNode[]; edges: BranchEdge[] }

/** Immediate parent + all descendants, plus direct references. No page limit. */
export function branchGraph(index: GraphIndex, focusId: string, branches: boolean, links: boolean): BranchGraph {
  if (!index.notes.has(focusId)) return { nodes: [], edges: [] };
  const nodes = new Map<string, BranchNode>([[focusId, { id: focusId, relations: [] }]]);
  const edges = new Map<string, BranchEdge>();
  const addNode = (id: string, relation: Relation) => {
    if (!index.notes.has(id)) return;
    const node = nodes.get(id) || { id, relations: [] };
    if (!node.relations.includes(relation)) node.relations.push(relation);
    nodes.set(id, node);
  };
  const addEdge = (source: string, target: string, kind: BranchEdge['kind']) => {
    if (source === target || !nodes.has(source) || !nodes.has(target)) return;
    const key = JSON.stringify([source, target, kind]);
    edges.set(key, { id: key, source, target, kind });
  };
  if (branches) {
    const parentId = index.notes.get(focusId)?.parent_id;
    if (parentId && parentId !== focusId) addNode(parentId, 'parent');
    const pending = [focusId];
    const descendants = new Set([focusId]);
    for (let i = 0; i < pending.length; i++) {
      for (const child of index.children.get(pending[i]) || []) {
        if (descendants.has(child)) continue;
        descendants.add(child); pending.push(child); addNode(child, 'child');
      }
    }
    for (const node of nodes.values()) {
      const parent = index.notes.get(node.id)?.parent_id;
      if (parent) addEdge(parent, node.id, 'branch');
    }
  }
  if (links) {
    for (const id of index.incoming.get(focusId) || []) addNode(id, 'incoming');
    for (const id of index.outgoing.get(focusId) || []) addNode(id, 'outgoing');
    for (const source of nodes.keys()) {
      for (const target of index.outgoing.get(source) || []) addEdge(source, target, 'link');
    }
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}
