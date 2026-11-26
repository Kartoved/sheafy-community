import { lazy } from 'react';

// App pulls in the whole editor graph (TipTap/ProseMirror ~380 KB) which is not
// needed until *after* unlock. Keeping it behind a lazy import means the unlock
// screen paints without waiting on that bundle. `prefetchApp` lets the unlock
// screen warm the chunk in the background while the user types their password,
// so there's no stall after submit. Both reference the exact same dynamic
// import specifier so Vite emits one shared chunk.
export const prefetchApp = () => import('./App');
export const LazyApp = lazy(prefetchApp);
