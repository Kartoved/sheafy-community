import { useEffect, useRef, type ReactNode, type TouchEvent } from 'react';

// Distance (px) the sheet has to be dragged down before letting go closes it.
const CLOSE_DISTANCE = 80;

// Bottom sheet that hosts the feeds list on mobile. Dragging the header down
// closes it; so do the backdrop and Escape. The gesture follows the finger that
// started it, by `identifier` — same ownership rule as the card swipe.
export function MobileFeedsSheet({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; y0: number; dy: number } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const findTouch = (e: TouchEvent) => {
    const d = drag.current;
    if (!d) return null;
    return Array.from(e.changedTouches).find(t => t.identifier === d.id) ?? null;
  };

  const onTouchStart = (e: TouchEvent) => {
    if (drag.current) return;
    const t = e.changedTouches[0];
    drag.current = { id: t.identifier, y0: t.clientY, dy: 0 };
    if (sheetRef.current) sheetRef.current.style.transition = 'none';
  };

  const onTouchMove = (e: TouchEvent) => {
    const t = findTouch(e);
    if (!t || !drag.current) return;
    drag.current.dy = Math.max(0, t.clientY - drag.current.y0);
    if (sheetRef.current) sheetRef.current.style.transform = `translateY(${drag.current.dy}px)`;
  };

  const onTouchEnd = (e: TouchEvent) => {
    if (!findTouch(e) || !drag.current) return;
    const { dy } = drag.current;
    drag.current = null;
    if (dy > CLOSE_DISTANCE) { onClose(); return; }
    const el = sheetRef.current;
    if (el) { el.style.transition = ''; el.style.transform = ''; }
  };

  return (
    <div className="mobile-feeds-sheet-root">
      <div className="mobile-feeds-backdrop" onClick={onClose} />
      <div ref={sheetRef} className="mobile-feeds-sheet" role="dialog" aria-label="Потоки">
        <div
          className="feeds-sheet-header"
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
          onTouchCancel={onTouchEnd}
        >
          <div className="feeds-sheet-grip" />
          <div className="feeds-sheet-title">Потоки</div>
        </div>
        <div className="feeds-sheet-scroll">{children}</div>
      </div>
    </div>
  );
}
