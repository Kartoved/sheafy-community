import { useCallback, useEffect, useRef } from 'react';

/**
 * Edge autoscroll for drag-and-drop inside a scrollable container.
 *
 * The feed is virtualized, so a drop target outside the viewport simply doesn't
 * exist in the DOM — without autoscroll, dragging a note anywhere far is
 * impossible rather than merely awkward. On touch it's worse: the drag's
 * `touchmove` handler calls `preventDefault()`, which suppresses native
 * scrolling entirely.
 *
 * Pointer position lives in a ref and is fed in from outside via `move()`. The
 * rAF loop reads that ref rather than reacting to events, because the case that
 * matters most is a *stationary* pointer parked at the edge — no more events
 * arrive, yet the list must keep moving.
 */

/**
 * How deep the edge-triggered zone reaches into the container. Proportional so
 * it stays usable on a short mobile viewport, where a fixed 120px band would
 * swallow a third of the screen and leave almost no neutral middle.
 */
const EDGE_ZONE_RATIO = 0.15;
const EDGE_ZONE_MIN_PX = 56;
const EDGE_ZONE_MAX_PX = 120;

/**
 * Scroll step per frame, ramped by how far into the zone the pointer sits.
 * At 60fps the top speed is ~1700 px/s — fast enough to cross a long feed
 * without feeling like the list bolted away.
 */
const MIN_SPEED_PX = 4;
const MAX_SPEED_PX = 28;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export interface DragAutoscrollOptions {
  /** Resolves the scrolling container. Called once per `start()`. */
  getScrollElement: () => HTMLElement | null;
  /**
   * Called after a frame that actually scrolled, with the current pointer
   * position. Callers use it to re-resolve what's now under the pointer — the
   * cards move, the pointer doesn't, so nothing else would tell them.
   */
  onScrollStep?: (clientX: number, clientY: number) => void;
}

export interface DragAutoscroll {
  /** Begin watching. Safe to call when already running. */
  start: () => void;
  /** Feed the latest pointer position. Cheap — writes a ref, no re-render. */
  move: (clientX: number, clientY: number) => void;
  /** Stop watching. Idempotent. */
  stop: () => void;
}

export function useDragAutoscroll(opts: DragAutoscrollOptions): DragAutoscroll {
  // Keep the latest callbacks reachable from the loop without restarting it.
  const optsRef = useRef(opts);
  useEffect(() => { optsRef.current = opts; });

  const rafRef = useRef<number | null>(null);
  const elRef = useRef<HTMLElement | null>(null);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);

  const stop = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    elRef.current = null;
    pointerRef.current = null;
  }, []);

  const tick = useCallback(() => {
    rafRef.current = requestAnimationFrame(tick);

    const el = elRef.current;
    const pointer = pointerRef.current;
    if (!el || !pointer) return;

    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return;

    const zone = clamp(rect.height * EDGE_ZONE_RATIO, EDGE_ZONE_MIN_PX, EDGE_ZONE_MAX_PX);
    const fromTop = pointer.y - rect.top;
    const fromBottom = rect.bottom - pointer.y;

    // `depth` is how far past the zone boundary the pointer has travelled,
    // normalized to 0..1. Squaring it makes the boundary a gentle creep and the
    // very edge a sprint, so a small hand movement picks the speed precisely.
    let direction = 0;
    let depth = 0;
    if (fromTop < zone) {
      direction = -1;
      depth = clamp((zone - fromTop) / zone, 0, 1);
    } else if (fromBottom < zone) {
      direction = 1;
      depth = clamp((zone - fromBottom) / zone, 0, 1);
    } else {
      return; // neutral middle
    }

    const maxScroll = el.scrollHeight - el.clientHeight;
    const current = el.scrollTop;
    // Already pinned against this end — don't fire onScrollStep for a no-op.
    if (direction < 0 && current <= 0) return;
    if (direction > 0 && current >= maxScroll) return;

    const speed = MIN_SPEED_PX + depth * depth * (MAX_SPEED_PX - MIN_SPEED_PX);
    const next = clamp(current + direction * speed, 0, Math.max(0, maxScroll));
    if (next === current) return;

    el.scrollTop = next;
    optsRef.current.onScrollStep?.(pointer.x, pointer.y);
  }, []);

  const start = useCallback(() => {
    elRef.current = optsRef.current.getScrollElement();
    if (rafRef.current === null) {
      rafRef.current = requestAnimationFrame(tick);
    }
  }, [tick]);

  const move = useCallback((clientX: number, clientY: number) => {
    pointerRef.current = { x: clientX, y: clientY };
  }, []);

  // A drag can be interrupted by the feed unmounting (switching feeds mid-drag).
  useEffect(() => stop, [stop]);

  const apiRef = useRef<DragAutoscroll>({ start, move, stop });
  return apiRef.current;
}
