import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';

const isEditable = (target: EventTarget | null) => target instanceof Element && !!target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]');

export function useGraphGestures(canvas: RefObject<HTMLDivElement>, onManualGesture: () => void) {
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const panValue = useRef(pan);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const space = useRef(false);
  const [isPanning, setIsPanning] = useState(false);
  const gesture = useRef<{ id: number; startX: number; startY: number; x: number; y: number; panX: number; panY: number } | null>(null);
  const frame = useRef(0);
  const suppressClickUntil = useRef(0);
  const manualCallback = useRef(onManualGesture);
  manualCallback.current = onManualGesture;
  const setPanOffset = useCallback((next: { x: number; y: number }) => { panValue.current = next; setPan(next); }, []);
  const resetPan = useCallback(() => setPanOffset({ x: 0, y: 0 }), [setPanOffset]);
  const applyPan = useCallback(() => {
    frame.current = 0;
    const g = gesture.current;
    if (g) setPanOffset({ x: g.panX + g.x - g.startX, y: g.panY + g.y - g.startY });
  }, [setPanOffset]);
  const finishPan = useCallback(() => {
    const g = gesture.current;
    if (!g) return;
    cancelAnimationFrame(frame.current);
    applyPan();
    if (Math.hypot(g.x - g.startX, g.y - g.startY) > 3) suppressClickUntil.current = performance.now() + 50;
    gesture.current = null;
    setIsPanning(false);
    if (canvas.current?.hasPointerCapture(g.id)) canvas.current.releasePointerCapture(g.id);
  }, [applyPan, canvas]);

  useEffect(() => {
    const keydown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || isEditable(e.target)) return;
      e.preventDefault(); e.stopImmediatePropagation();
      space.current = true; setSpaceHeld(true);
    };
    const release = () => { space.current = false; setSpaceHeld(false); finishPan(); };
    const keyup = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || !space.current) return;
      e.preventDefault(); e.stopImmediatePropagation(); release();
    };
    const visibility = () => { if (document.hidden) release(); };
    document.addEventListener('keydown', keydown, true);
    document.addEventListener('keyup', keyup, true);
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      document.removeEventListener('keydown', keydown, true);
      document.removeEventListener('keyup', keyup, true);
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', visibility);
      cancelAnimationFrame(frame.current);
      const g = gesture.current;
      gesture.current = null;
      if (g && canvas.current?.hasPointerCapture(g.id)) canvas.current.releasePointerCapture(g.id);
    };
  }, [canvas, finishPan]);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      manualCallback.current();
      if (!e.altKey || e.ctrlKey || !(e.target instanceof Element)) return;
      const content = e.target.closest('.ng-card')?.querySelector<HTMLElement>('.ng-content-full');
      if (!content) return;
      e.preventDefault(); e.stopImmediatePropagation();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? content.clientHeight : 1;
      content.scrollTop += e.deltaY * unit;
      content.scrollLeft += e.deltaX * unit;
    };
    // React delegates wheel events passively; Alt-scroll needs a native listener.
    el.addEventListener('wheel', wheel, { capture: true, passive: false });
    return () => el.removeEventListener('wheel', wheel, true);
  }, [canvas]);

  const onPointerDownCapture = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (!space.current || e.pointerType === 'touch' || e.button !== 0 || isEditable(e.target)) return;
    e.preventDefault(); e.stopPropagation();
    manualCallback.current();
    gesture.current = { id: e.pointerId, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, panX: panValue.current.x, panY: panValue.current.y };
    setIsPanning(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  }, []);
  const onPointerMoveCapture = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    e.preventDefault(); e.stopPropagation();
    g.x = e.clientX; g.y = e.clientY;
    if (!frame.current) frame.current = requestAnimationFrame(applyPan);
  }, [applyPan]);
  const onPointerEndCapture = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (gesture.current?.id !== e.pointerId) return;
    e.preventDefault(); e.stopPropagation(); finishPan();
  }, [finishPan]);
  const consumePanClick = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    if (!space.current && performance.now() >= suppressClickUntil.current) return false;
    e.preventDefault(); e.stopPropagation(); return true;
  }, []);
  return { pan, spaceHeld, isPanning, setPanOffset, resetPan, consumePanClick,
    pointerHandlers: { onPointerDownCapture, onPointerMoveCapture, onPointerUpCapture: onPointerEndCapture, onPointerCancelCapture: onPointerEndCapture } };
}
