// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useDragAutoscroll } from '../../hooks/useDragAutoscroll';

// The container: 600px tall, starting at viewport y=0, with 5000px of content.
// Edge zone = clamp(600 * 0.15, 56, 120) = 90px, so y < 90 scrolls up and
// y > 510 scrolls down.
const HEIGHT = 600;
const SCROLL_HEIGHT = 5000;
const ZONE = 90;

function makeContainer(scrollTop = 1000): HTMLElement {
  const el = document.createElement('div');
  Object.defineProperty(el, 'clientHeight', { value: HEIGHT, configurable: true });
  Object.defineProperty(el, 'scrollHeight', { value: SCROLL_HEIGHT, configurable: true });
  el.getBoundingClientRect = () => ({
    top: 0, bottom: HEIGHT, left: 0, right: 400,
    width: 400, height: HEIGHT, x: 0, y: 0, toJSON: () => ({}),
  });
  el.scrollTop = scrollTop;
  return el;
}

/** Hand-driven rAF so tests advance exactly one frame at a time. */
let frameQueue: FrameRequestCallback[] = [];
let nextHandle = 1;

function runFrames(n: number) {
  for (let i = 0; i < n; i++) {
    const due = frameQueue;
    frameQueue = [];
    for (const cb of due) cb(performance.now());
  }
}

describe('useDragAutoscroll', () => {
  beforeEach(() => {
    frameQueue = [];
    nextHandle = 1;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frameQueue.push(cb);
      return nextHandle++;
    });
    vi.stubGlobal('cancelAnimationFrame', () => { frameQueue = []; });
  });

  afterEach(() => { vi.unstubAllGlobals(); });

  const setup = (el: HTMLElement | null) => {
    const onScrollStep = vi.fn();
    const hook = renderHook(() =>
      useDragAutoscroll({ getScrollElement: () => el, onScrollStep }),
    );
    return { hook, onScrollStep };
  };

  it('leaves the container alone while the pointer is in the neutral middle', () => {
    const el = makeContainer();
    const { hook, onScrollStep } = setup(el);

    act(() => { hook.result.current.start(); hook.result.current.move(200, HEIGHT / 2); });
    act(() => runFrames(5));

    expect(el.scrollTop).toBe(1000);
    expect(onScrollStep).not.toHaveBeenCalled();
  });

  it('scrolls down frame after frame while the pointer sits at the bottom edge', () => {
    const el = makeContainer();
    const { hook, onScrollStep } = setup(el);

    act(() => { hook.result.current.start(); hook.result.current.move(200, HEIGHT - 5); });

    act(() => runFrames(1));
    const afterOne = el.scrollTop;
    expect(afterOne).toBeGreaterThan(1000);

    // The pointer never moves again — the loop, not the events, keeps it going.
    act(() => runFrames(3));
    expect(el.scrollTop).toBeGreaterThan(afterOne);
    expect(onScrollStep).toHaveBeenCalledWith(200, HEIGHT - 5);
  });

  it('scrolls up at the top edge', () => {
    const el = makeContainer();
    const { hook } = setup(el);

    act(() => { hook.result.current.start(); hook.result.current.move(200, 5); });
    act(() => runFrames(1));

    expect(el.scrollTop).toBeLessThan(1000);
  });

  it('ramps: deep into the zone moves further per frame than the zone boundary', () => {
    const edge = makeContainer();
    const boundary = makeContainer();

    const a = setup(edge);
    act(() => { a.hook.result.current.start(); a.hook.result.current.move(200, HEIGHT - 1); });
    act(() => runFrames(1));

    const b = setup(boundary);
    act(() => { b.hook.result.current.start(); b.hook.result.current.move(200, HEIGHT - ZONE + 2); });
    act(() => runFrames(1));

    const edgeStep = edge.scrollTop - 1000;
    const boundaryStep = boundary.scrollTop - 1000;
    expect(edgeStep).toBeGreaterThan(boundaryStep * 2);
  });

  it('does nothing once pinned against the end it is heading for', () => {
    const el = makeContainer(0);
    const { hook, onScrollStep } = setup(el);

    act(() => { hook.result.current.start(); hook.result.current.move(200, 5); });
    act(() => runFrames(3));

    expect(el.scrollTop).toBe(0);
    expect(onScrollStep).not.toHaveBeenCalled();
  });

  it('clamps the final step to the bottom instead of overshooting', () => {
    const maxScroll = SCROLL_HEIGHT - HEIGHT;
    const el = makeContainer(maxScroll - 3);
    const { hook } = setup(el);

    act(() => { hook.result.current.start(); hook.result.current.move(200, HEIGHT - 1); });
    act(() => runFrames(2));

    expect(el.scrollTop).toBe(maxScroll);
  });

  it('stop() halts the loop', () => {
    const el = makeContainer();
    const { hook } = setup(el);

    act(() => { hook.result.current.start(); hook.result.current.move(200, HEIGHT - 5); });
    act(() => runFrames(1));
    const stopped = el.scrollTop;

    act(() => { hook.result.current.stop(); });
    act(() => runFrames(5));

    expect(el.scrollTop).toBe(stopped);
  });

  it('stops when the component unmounts mid-drag (e.g. switching feeds)', () => {
    const el = makeContainer();
    const { hook } = setup(el);

    act(() => { hook.result.current.start(); hook.result.current.move(200, HEIGHT - 5); });
    act(() => runFrames(1));
    const atUnmount = el.scrollTop;

    act(() => { hook.unmount(); });
    act(() => runFrames(5));

    expect(el.scrollTop).toBe(atUnmount);
  });

  it('survives a missing scroll container', () => {
    const { hook } = setup(null);

    expect(() => {
      act(() => { hook.result.current.start(); hook.result.current.move(200, 5); });
      act(() => runFrames(3));
    }).not.toThrow();
  });
});
