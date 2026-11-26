/**
 * Restore native Object.getOwnPropertyDescriptor when a browser extension has
 * replaced it with a self-recursing wrapper.
 *
 * Some anti-fingerprinting / user-agent-spoofing extensions monkey-patch
 * `Object.getOwnPropertyDescriptor` to hide navigator/screen properties
 * (userAgent, platform, innerWidth, clientWidth…). When two such injectors
 * stack, the "saved original" ends up pointing back at the wrapper, so every
 * descriptor lookup recurses → "Maximum call stack size exceeded" during heavy
 * React renders (the virtualized feed reads clientWidth/innerWidth on every
 * measure, so it's the first to blow the stack).
 *
 * A freshly created same-origin iframe gets its own realm with pristine
 * built-ins that these page-realm patches usually don't reach. We borrow the
 * clean function from there. Best-effort: if the iframe realm is also patched,
 * or the property is locked, we leave things as-is — never worse than before.
 */

function isNative(fn: unknown): boolean {
  try {
    return typeof fn === 'function'
      && /\{\s*\[native code\]\s*\}/.test(Function.prototype.toString.call(fn));
  } catch {
    return false;
  }
}

/** True when a global descriptor primitive looks tampered with. */
export function descriptorPrimitiveTampered(): boolean {
  return !isNative(Object.getOwnPropertyDescriptor);
}

export function restoreNativeGlobals(): void {
  try {
    if (isNative(Object.getOwnPropertyDescriptor)) return; // nothing to fix

    const iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.display = 'none';
    // Attach to <html>, NOT <body>: keeps it out of the extension-blocker's
    // body MutationObserver, and we keep it attached for the page's lifetime
    // (a detached iframe's borrowed functions can go dead in some engines).
    (document.documentElement || document.head || document.body).appendChild(iframe);

    const cw = iframe.contentWindow as (Window & typeof globalThis) | null;
    if (!cw) return;

    // Native Object.getOwnPropertyDescriptor ignores its `this`, so a cross-realm
    // reference is safe to use directly.
    if (isNative(cw.Object.getOwnPropertyDescriptor) && !isNative(Object.getOwnPropertyDescriptor)) {
      Object.getOwnPropertyDescriptor = cw.Object.getOwnPropertyDescriptor;
    }
    if (isNative(cw.Object.getOwnPropertyDescriptors) && !isNative(Object.getOwnPropertyDescriptors)) {
      Object.getOwnPropertyDescriptors = cw.Object.getOwnPropertyDescriptors;
    }
    // Iframe intentionally left attached (hidden) to keep the realm alive.
  } catch {
    /* best-effort — the rescue must never be what breaks boot */
  }
}
