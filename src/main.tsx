import { StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { LazyApp } from './lazyApp.ts'
import { AppDBProvider } from './db/DBContext.tsx'
import { AppErrorBoundary } from './ErrorBoundary.tsx'
import { CryptoProvider } from './crypto/CryptoContext.tsx'
import { startExtensionBlocker } from './utils/extensionBlocker'
import { restoreNativeGlobals } from './utils/restoreNativeGlobals'
import './index.css'
// Keep the (small) theme CSS in the entry chunk so the unlock screen is themed
// correctly with no flash — the heavy App/TipTap JS still loads lazily.
import './helm-lab.css'

// Undo any extension that poisoned Object.getOwnPropertyDescriptor with a
// self-recursing wrapper (anti-fingerprint spoofers) — must run before React
// reads any descriptors. See restoreNativeGlobals for the full story.
restoreNativeGlobals();

// Start blocking browser extension injections before React renders
startExtensionBlocker();

const root = createRoot(document.getElementById('root')!);
if (import.meta.env.DEV && new URLSearchParams(location.search).has('graph-demo')) {
  // A local-only sandbox: no CryptoProvider, SQLite, relay or account writes.
  void import('./graph/GraphDemo').then(({ default: GraphDemo }) => root.render(<StrictMode><GraphDemo /></StrictMode>));
} else root.render(
  <StrictMode>
    <AppErrorBoundary>
      <CryptoProvider>
        <AppDBProvider>
          {/* App is lazy so the unlock screen doesn't wait on the editor bundle.
              UnlockScreen prefetches this chunk while the user types, so in the
              common path it's already cached by the time we render here. */}
          <Suspense fallback={<div style={{ padding: '2rem', color: 'var(--text)', textAlign: 'center' }}>⏳ Загрузка…</div>}>
            <LazyApp />
          </Suspense>
        </AppDBProvider>
      </CryptoProvider>
    </AppErrorBoundary>
  </StrictMode>,
)
