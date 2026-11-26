import dagre from '@dagrejs/dagre';
import type { BranchGraph } from './branchGraph';

export interface LayoutPosition { id: string; x: number; y: number }
export interface CardSize { width: number; height: number }

/** Directional tentacles, packed as rectangles instead of widely spaced rings. */
export function layoutBranch(graph: BranchGraph, focusId: string, sizes: Record<string, CardSize> = {}): LayoutPosition[] {
  if (!graph.nodes.length) return [];
  const layout = new dagre.graphlib.Graph({ multigraph: true });
  layout.setGraph({ rankdir: 'LR', ranksep: 100, nodesep: 50, ranker: 'longest-path' });
  layout.setDefaultEdgeLabel(() => ({}));
  for (const node of graph.nodes) layout.setNode(node.id, { width: node.id === focusId ? 360 : 320, height: 340 });
  for (const edge of graph.edges) layout.setEdge(edge.source, edge.target, { weight: edge.kind === 'branch' ? 4 : 1 }, edge.id);
  dagre.layout(layout);
  // Branch edges establish the arms; references remain cross-links, not shortcuts
  // that would pull a grandchild back onto the first ring.
  const adjacency = new Map(graph.nodes.map(n => [n.id, [] as string[]]));
  for (const edge of [...graph.edges].sort((a, b) => Number(a.kind === 'link') - Number(b.kind === 'link'))) {
    adjacency.get(edge.source)?.push(edge.target);
    adjacency.get(edge.target)?.push(edge.source);
  }
  const children = new Map<string, string[]>();
  const depth = new Map([[focusId, 0]]);
  const queue = [focusId];
  // Traverse branch connectivity before adding direct reference arms.
  const branchAdjacency = new Map(graph.nodes.map(n => [n.id, [] as string[]]));
  for (const edge of graph.edges.filter(e => e.kind === 'branch')) {
    branchAdjacency.get(edge.source)?.push(edge.target);
    branchAdjacency.get(edge.target)?.push(edge.source);
  }
  const traverse = (start: number, links: boolean) => {
    for (let i = start; i < queue.length; i++) {
      const id = queue[i];
      const next = (links ? adjacency : branchAdjacency).get(id) || [];
      for (const target of next) {
        if (depth.has(target)) continue;
        depth.set(target, depth.get(id)! + 1);
        children.set(id, [...(children.get(id) || []), target]);
        queue.push(target);
      }
    }
  };
  traverse(0, false);
  traverse(0, true);
  // Keep malformed/disconnected input visible without fabricating a stored edge.
  for (const node of graph.nodes) if (!depth.has(node.id)) {
    depth.set(node.id, 1); queue.push(node.id);
    children.set(focusId, [...(children.get(focusId) || []), node.id]);
  }
  const weights = new Map<string, number>();
  for (let i = queue.length - 1; i >= 0; i--) {
    const id = queue[i];
    weights.set(id, Math.max(1, (children.get(id) || []).reduce((sum, child) => sum + (weights.get(child) || 1), 0)));
    children.get(id)?.sort((a, b) => layout.node(a).y - layout.node(b).y || a.localeCompare(b));
  }
  const angles = new Map<string, number>();
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  const rootChildren = children.get(focusId) || [];
  const groups = [
    { ids: rootChildren.filter(id => byId.get(id)!.relations.includes('parent')), start: Math.PI * .8, sweep: Math.PI * .4 },
    { ids: rootChildren.filter(id => !byId.get(id)!.relations.includes('parent') && byId.get(id)!.relations.includes('child')), start: -Math.PI * .4, sweep: Math.PI * .8 },
    { ids: rootChildren.filter(id => !byId.get(id)!.relations.some(r => r === 'parent' || r === 'child') && byId.get(id)!.relations.includes('incoming')), start: -Math.PI * .78, sweep: Math.PI * .25 },
    { ids: rootChildren.filter(id => !byId.get(id)!.relations.some(r => r === 'parent' || r === 'child' || r === 'incoming')), start: Math.PI * .53, sweep: Math.PI * .25 },
  ];
  const sectors: { id: string; start: number; sweep: number }[] = [];
  const assign = (list: string[], start: number, sweep: number) => {
    const total = list.reduce((sum, child) => sum + weights.get(child)!, 0);
    let cursor = start;
    for (const child of list) {
      const part = sweep * weights.get(child)! / total;
      angles.set(child, cursor + part / 2);
      sectors.push({ id: child, start: cursor, sweep: part });
      cursor += part;
    }
  };
  for (const group of groups) assign(group.ids, group.start, group.sweep);
  for (let i = 0; i < sectors.length; i++) {
    const sector = sectors[i];
    assign(children.get(sector.id) || [], sector.start, sector.sweep);
  }
  const cardSize = (id: string) => sizes[id] || { width: id === focusId ? 360 : 320, height: id === focusId ? 640 : 350 };
  const parent = new Map<string, string>();
  for (const [id, list] of children) for (const child of list) parent.set(child, id);
  type Box = LayoutPosition & CardSize;
  const placed = new Map<string, Box>();
  const grid = new Map<string, Set<string>>();
  const gap = 34, cell = 400;
  const keys = (box: Box) => {
    const result: string[] = [];
    for (let x = Math.floor((box.x - gap) / cell); x <= Math.floor((box.x + box.width + gap) / cell); x++)
      for (let y = Math.floor((box.y - gap) / cell); y <= Math.floor((box.y + box.height + gap) / cell); y++) result.push(`${x}:${y}`);
    return result;
  };
  const save = (box: Box) => {
    placed.set(box.id, box);
    for (const key of keys(box)) { if (!grid.has(key)) grid.set(key, new Set()); grid.get(key)!.add(box.id); }
  };
  save({ id: focusId, x: 0, y: 0, ...cardSize(focusId) });
  for (const id of queue.slice(1)) {
    const from = placed.get(parent.get(id) || focusId)!;
    const size = cardSize(id);
    const angle = angles.get(id) || 0;
    const vx = Math.cos(angle), vy = Math.sin(angle);
    const distance = Math.min(
      Math.abs(vx) > .00001 ? ((from.width + size.width) / 2 + gap) / Math.abs(vx) : Infinity,
      Math.abs(vy) > .00001 ? ((from.height + size.height) / 2 + gap) / Math.abs(vy) : Infinity,
    );
    const box: Box = { id, ...size, x: from.x + from.width / 2 + vx * distance - size.width / 2, y: from.y + from.height / 2 + vy * distance - size.height / 2 };
    for (;;) {
      const candidates = new Set<string>();
      for (const key of keys(box)) for (const candidate of grid.get(key) || []) candidates.add(candidate);
      let move = 0;
      for (const candidate of candidates) {
        const other = placed.get(candidate)!;
        if (box.x >= other.x + other.width + gap || other.x >= box.x + box.width + gap || box.y >= other.y + other.height + gap || other.y >= box.y + box.height + gap) continue;
        const exitX = Math.abs(vx) < .00001 ? Infinity : vx > 0 ? (other.x + other.width + gap - box.x) / vx : (box.x + box.width + gap - other.x) / -vx;
        const exitY = Math.abs(vy) < .00001 ? Infinity : vy > 0 ? (other.y + other.height + gap - box.y) / vy : (box.y + box.height + gap - other.y) / -vy;
        move = Math.max(move, Math.min(exitX, exitY) + 1);
      }
      if (!move) break;
      box.x += vx * move; box.y += vy * move;
    }
    save(box);
  }
  return graph.nodes.map(({ id }) => ({ id, x: placed.get(id)!.x, y: placed.get(id)!.y }));
}
