import { memo, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { BranchEdge, BranchNode } from './branchGraph';

/** Visual emphasis never changes the geometry sent to the routing worker. */
export const GraphReadability = memo(function GraphReadability({ canvas, nodes, edges, focusId }: {
  canvas: RefObject<HTMLDivElement>; nodes: BranchNode[]; edges: BranchEdge[]; focusId: string;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const active = hovered || focused || pinned;
  const reset = useRef(() => {});
  reset.current = () => { setHovered(null); setFocused(null); setPinned(null); };
  const neighbours = useMemo(() => {
    const map = new Map<string, { nodes: Set<string>; edges: Set<string>; parents: number; children: number; links: number }>();
    for (const edge of edges) for (const id of [edge.source, edge.target]) {
      let entry = map.get(id);
      if (!entry) { entry = { nodes: new Set([id]), edges: new Set(), parents: 0, children: 0, links: 0 }; map.set(id, entry); }
      entry.nodes.add(edge.source); entry.nodes.add(edge.target); entry.edges.add(edge.id);
      if (edge.kind === 'link') entry.links++;
      else if (edge.target === id) entry.parents++;
      else entry.children++;
    }
    return map;
  }, [edges]);
  const entry = active ? neighbours.get(active) : undefined;

  useEffect(() => { reset.current(); }, [focusId]);
  useEffect(() => {
    const visible = new Set(nodes.map(node => node.id));
    setHovered(id => id && visible.has(id) ? id : null);
    setPinned(id => id && visible.has(id) ? id : null);
    setFocused(id => id && visible.has(id) ? id : null);
  }, [nodes]);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const cardId = (target: EventTarget | null) => target instanceof Element
      ? target.closest<HTMLElement>('[data-graph-id]')?.dataset.graphId || null : null;
    const busy = () => !!el.closest('.ng-space-pan') || el.classList.contains('ng-card-dragging');
    let hoverTimer: ReturnType<typeof setTimeout> | undefined;
    let hoverTarget: string | null = null;
    const queueHover = (id: string | null) => {
      if (id === hoverTarget) return;
      hoverTarget = id;
      clearTimeout(hoverTimer);
      // Cross small gaps without flashing the whole map back to full opacity.
      hoverTimer = setTimeout(() => setHovered(id), id ? 60 : 140);
    };
    const over = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || busy()) return;
      queueHover(cardId(e.target));
    };
    const out = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || busy()) return;
      queueHover(cardId(e.relatedTarget));
    };
    const leave = () => queueHover(null);
    const click = (e: MouseEvent) => {
      if (e.defaultPrevented || busy() || !(e.target instanceof Element)) return;
      if (e.target.closest('button, a, .ng-node-handle, .ng-trace-status')) return;
      if (window.getSelection()?.toString()) return;
      const id = cardId(e.target);
      setPinned(previous => previous === id ? null : id);
      if (!id) { setHovered(null); setFocused(null); }
    };
    const focus = (e: FocusEvent) => setFocused(cardId(e.target));
    const blur = (e: FocusEvent) => setFocused(cardId(e.relatedTarget));
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || !el.classList.contains('ng-trace-active')) return;
      clearTimeout(hoverTimer); hoverTarget = null;
      e.preventDefault(); e.stopImmediatePropagation(); reset.current();
    };
    el.addEventListener('pointerover', over);
    el.addEventListener('pointerout', out);
    el.addEventListener('pointerleave', leave);
    el.addEventListener('click', click);
    el.addEventListener('focusin', focus);
    el.addEventListener('focusout', blur);
    window.addEventListener('keydown', key, true);
    return () => {
      clearTimeout(hoverTimer);
      el.removeEventListener('pointerover', over); el.removeEventListener('pointerout', out);
      el.removeEventListener('pointerleave', leave); el.removeEventListener('click', click);
      el.removeEventListener('focusin', focus); el.removeEventListener('focusout', blur);
      window.removeEventListener('keydown', key, true);
    };
  }, [canvas, focusId, nodes]);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const apply = () => {
      el.classList.toggle('ng-trace-active', !!active);
      el.querySelectorAll<HTMLElement>('.react-flow__node').forEach(node => {
        const id = node.dataset.id || '';
        if (id === active) node.dataset.ngTrace = 'anchor';
        else if (entry?.nodes.has(id)) node.dataset.ngTrace = 'near';
        else delete node.dataset.ngTrace;
      });
      el.querySelectorAll<SVGGElement>('.react-flow__edge').forEach(edge => {
        if (entry?.edges.has(edge.dataset.id || '')) edge.dataset.ngTrace = 'near';
        else delete edge.dataset.ngTrace;
      });
    };
    apply();
    // Virtualized cards/paths must receive the same emphasis when they mount.
    const observer = new MutationObserver(apply);
    observer.observe(el, { childList: true, subtree: true });
    return () => { observer.disconnect(); el.classList.remove('ng-trace-active'); };
  }, [canvas, active, entry]);
  if (!edges.length) return null;
  return <div className="ng-trace-status">
    {active ? <>
      <span>{entry ? `Родитель: ${entry.parents} · Дочерние: ${entry.children} · Ссылки: ${entry.links}` : 'У этой карточки нет видимых связей'}</span>
      <span className="ng-trace-mode">{pinned === active ? 'Закреплено' : 'Прямые связи'}</span>
      <button aria-label="Сбросить подсветку связей" onClick={() => reset.current()}>Сбросить</button>
    </> : <span>Наведи на карточку, чтобы проследить связи · Нажми на текст, чтобы закрепить</span>}
  </div>;
});
