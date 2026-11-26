// Custom background image — a device-local appearance preference.
//
// NOT synced (it's a per-device cosmetic choice, and would be large to ship
// over relays). Stored as a single downscaled WebP blob in IndexedDB. Applied
// by setting --user-bg (a url()) + data-user-bg="1" on <html>; index.css renders
// a fixed backmost layer and clears every theme's own page background so the
// image shows through in any theme. Readability of a given image is the user's
// call — we intentionally don't force a scrim.

const DB_NAME = 'sn-prefs';
const STORE = 'kv';
const KEY = 'bg-image';

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(): Promise<Blob | null> {
  try {
    const db = await openDB();
    return await new Promise((resolve) => {
      const rq = db.transaction(STORE, 'readonly').objectStore(STORE).get(KEY);
      rq.onsuccess = () => resolve((rq.result as Blob) ?? null);
      rq.onerror = () => resolve(null);
    });
  } catch { return null; }
}

async function idbPut(blob: Blob): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(blob, KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDel(): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch { /* ignore */ }
}

// Downscale to keep memory sane — most wallpapers are far larger than needed.
async function downscale(file: File, max = 1920, quality = 0.82): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * scale);
    const h = Math.round(bmp.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) { bmp.close?.(); return file; }
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const out = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/webp', quality));
    return out ?? file;
  } catch { return file; }
}

let currentUrl: string | null = null;

function applyBlob(blob: Blob): void {
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  currentUrl = URL.createObjectURL(blob);
  const el = document.documentElement;
  el.style.setProperty('--user-bg', `url("${currentUrl}")`);
  el.setAttribute('data-user-bg', '1');
}

/** Load any saved background and apply it. Call once on startup. */
export async function initBgImage(): Promise<void> {
  const blob = await idbGet();
  if (blob) applyBlob(blob);
}

/** Pick a new background from a File: downscale, persist, apply immediately. */
export async function setBgImage(file: File): Promise<void> {
  const blob = await downscale(file);
  await idbPut(blob);
  applyBlob(blob);
}

/** Remove the custom background. */
export async function clearBgImage(): Promise<void> {
  await idbDel();
  if (currentUrl) { URL.revokeObjectURL(currentUrl); currentUrl = null; }
  const el = document.documentElement;
  el.style.removeProperty('--user-bg');
  el.removeAttribute('data-user-bg');
}

export function hasBgImage(): boolean {
  return typeof document !== 'undefined' && document.documentElement.hasAttribute('data-user-bg');
}
