import { memo, useEffect, useRef, useState, type RefObject } from 'react';
import { useReactFlow, useStore, type Node, type XYPosition } from '@xyflow/react';
import { cardsOverlap, type CardRect } from './collision';

export const CARD_GRID = 40;
type Preview = CardRect & { id: string; blocked: boolean };

/** Only the contour changes during a drag. Routing keeps the committed geometry. */
export const GridCardDrag = memo(function GridCardDrag({ canvas, nodes, disabled, onCommit }: {
  canvas: RefObject<HTMLDivElement>; nodes: Node[]; disabled: boolean;
  onCommit: (id: string, position: XYPosition) => void;
}) {
  const flow = useReactFlow();
  const [preview, setPreview] = useState<Preview | null>(null);
  const transform = useStore(s => s.transform);
  const commit = useRef(onCommit);
  commit.current = onCommit;
  useEffect(() => {
    const el = canvas.current;
    if (!el || disabled) return;
    let drag: { pointer: number; start: XYPosition; origin: CardRect; id: string; boxes: CardRect[]; next: Preview | null } | null = null;
    let frame = 0;
    const cancel = () => {
      const active = drag;
      drag = null;
      cancelAnimationFrame(frame); frame = 0;
      setPreview(null);
      el.classList.remove('ng-card-dragging');
      if (active && el.hasPointerCapture(active.pointer)) el.releasePointerCapture(active.pointer);
    };
    const rect = (node: Node): CardRect => ({ ...node.position,
      width: node.measured?.width || node.width || 320,
      height: node.measured?.height || node.height || 780,
    });
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || !e.isPrimary || el.closest('.ng-space-pan') || !(e.target instanceof Element)) return;
      const header = e.target.closest('.ng-node-handle');
      const id = header?.closest<HTMLElement>('[data-graph-id]')?.dataset.graphId;
      const node = nodes.find(n => n.id === id);
      if (!node || node.data.center) return;
      e.preventDefault(); e.stopPropagation();
      drag = { pointer: e.pointerId, start: flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }),
        origin: rect(node), id: node.id, boxes: nodes.filter(n => n.id !== node.id).map(rect), next: null };
      el.setPointerCapture(e.pointerId);
    };
    const update = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.pointer) return;
      const point = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      const dx = point.x - drag.start.x, dy = point.y - drag.start.y;
      if (!drag.next && Math.hypot(dx, dy) * flow.getZoom() < 4) return;
      const x = Math.round((drag.origin.x + dx) / CARD_GRID) * CARD_GRID;
      const y = Math.round((drag.origin.y + dy) / CARD_GRID) * CARD_GRID;
      if (drag.next?.x === x && drag.next.y === y) return;
      const candidate = { ...drag.origin, x, y };
      drag.next = { ...candidate, id: drag.id, blocked: drag.boxes.some(box => cardsOverlap(candidate, box)) };
      el.classList.add('ng-card-dragging');
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; setPreview(drag?.next || null); });
    };
    const move = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.pointer) return;
      e.preventDefault(); e.stopPropagation(); update(e);
    };
    const up = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.pointer) return;
      e.preventDefault(); e.stopPropagation(); update(e);
      const next = drag.next;
      cancel();
      if (next && !next.blocked) commit.current(next.id, { x: next.x, y: next.y });
    };
    const key = (e: KeyboardEvent) => {
      if (e.code !== 'Escape' || !drag) return;
      e.preventDefault(); e.stopImmediatePropagation(); cancel();
    };
    el.addEventListener('pointerdown', down, true);
    el.addEventListener('pointermove', move, true);
    el.addEventListener('pointerup', up, true);
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('lostpointercapture', cancel);
    el.addEventListener('wheel', cancel, { capture: true, passive: true });
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', cancel);
    return () => {
      cancel();
      el.removeEventListener('pointerdown', down, true);
      el.removeEventListener('pointermove', move, true);
      el.removeEventListener('pointerup', up, true);
      el.removeEventListener('pointercancel', cancel);
      el.removeEventListener('lostpointercapture', cancel);
      el.removeEventListener('wheel', cancel, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', cancel);
    };
  }, [canvas, nodes, disabled, flow]);
  if (!preview) return null;
  return <div className={`ng-drag-preview${preview.blocked ? ' ng-drag-blocked' : ''}`} data-blocked={preview.blocked}
    style={{ width: preview.width, height: preview.height, transform: `translate(${transform[0] + preview.x * transform[2]}px, ${transform[1] + preview.y * transform[2]}px) scale(${transform[2]})` }}>
    <span>{preview.blocked ? 'Место занято · перенос отменится' : 'Отпусти, чтобы переместить'}</span>
  </div>;
});
