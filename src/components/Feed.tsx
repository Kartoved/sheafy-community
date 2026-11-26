import React, { useRef, useState, useEffect, useCallback, lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useCommand } from '../hotkeys/runtime';
import { useDragAutoscroll } from '../hooks/useDragAutoscroll';
import { isInBranchOf } from '../utils/noteAncestry';
import { STATUS_LABEL } from '../utils/statusLabels';
import { deleteBranches, restoreNotes } from '../db/noteDeletion';
import { recordUnlockedFeedReady } from '../utils/unlockTiming';
import { useNotes } from '../db/hooks';
import { extractPlainText, extractTags } from '../db/notesCache';
import { copyNoteToClipboard } from '../utils/noteClipboard';
import { useDB } from '../db/DBContext';
import { useCrypto } from '../crypto/CryptoContext';
import { storePendingBacklink } from '../utils/backlinkClipboard';
import { IconEdit, IconChevronRight, IconClipboard, IconCopy, IconPin, IconTimer, IconTrash, IconTarget } from './icons';
import { NoteCard } from './NoteCard';
import { SnSelect } from './SnSelect';
import { showToast } from './Toast';
import { pluralRu } from '../utils/pluralRu';
import { countSessionsByTask } from '../utils/pomodoroEstimate';

// Fraction of a card's width that counts as the "drop as sibling" half; past it
// the drop nests the note as a child. Touch gets a wider sibling half to offset
// how much less precise a fingertip is than a cursor.
const MOUSE_ZONE_RATIO = 0.5;
const TOUCH_ZONE_RATIO = 0.55;

// Lazy: only needed when user opens zen-mode or switches to kanban view.
const NoteModal = lazy(() => import('./NoteModal').then(m => ({ default: m.NoteModal })));
const KanbanView = lazy(() => import('./KanbanView').then(m => ({ default: m.KanbanView })));

// Context menu panel that measures its own rendered size and clamps the
// origin so the menu always fits in the viewport (works for tall menus
// triggered near the bottom of the page, both desktop and mobile).
function ContextMenuPanel({
  originX, originY, children,
}: { originX: number; originY: number; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const PAD = 8;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = originX;
    let top = originY;
    if (left + rect.width + PAD > vw) left = Math.max(PAD, vw - rect.width - PAD);
    if (top + rect.height + PAD > vh) top = Math.max(PAD, vh - rect.height - PAD);
    setPos({ top, left });
  }, [originX, originY]);

  return (
    <div
      ref={ref}
      className="sn-ctx-menu"
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        top: pos?.top ?? originY,
        left: pos?.left ?? originX,
        background: 'var(--card-bg)',
        backdropFilter: 'blur(16px)',
        WebkitBackdropFilter: 'blur(16px)',
        border: '1px solid var(--line)',
        borderRadius: '12px',
        padding: '6px',
        minWidth: '190px',
        maxHeight: 'calc(100dvh - 16px)',
        overflowY: 'auto',
        boxShadow: '0 8px 32px rgba(0,0,0,0.25)',
        zIndex: 4001,
        // Hide until measured to avoid a flash at the wrong position.
        visibility: pos ? 'visible' : 'hidden',
      }}
    >
      {children}
    </div>
  );
}

/**
 * Returns a sort_key lexicographically between `after` and `before`.
 * Appends a single digit ('5' first, then lower) to `after` until a value
 * strictly between the two bounds is found. Recurses with '0' appended when
 * all single digits are exhausted (handles tightly-packed keys).
 */
function sortKeyBetween(after: string, before: string | null): string {
  if (!before) return after + '5';
  for (const d of ['5', '4', '3', '2', '1', '0']) {
    const candidate = after + d;
    if (candidate > after && candidate < before) return candidate;
  }
  return sortKeyBetween(after + '0', before);
}

interface FeedProps {
  rootNotes?: ReturnType<typeof useNotes>;
  parentId?: string | null;
  feedId?: string | null;
  localNpub?: string;
  myRole?: 'owner' | 'admin' | 'participant' | 'reader';
  onNoteClick?: (id: string) => void;
  onOpenGraph?: (id: string) => void;
  replyingToId?: string | null;
  editingNote?: any | null;
  onStartReply?: (id: string) => void;
  onCancelReply?: () => void;
  onSubmitReply?: (parentId: string, text: string, propsJson: string) => void;
  onStartEdit?: (note: any) => void;
  onCancelEdit?: () => void;
  onSubmitEdit?: (id: string, text: string, propsJson: string) => void;
  searchQuery?: string;
  selectedTags?: Set<string>;
  selectedSkills?: Set<string>;
  selectedDate?: string | null;
  statusFilter?: string | null;
  onResetFilters?: () => void;
  onStartPomodoro?: (taskId: string, taskTitle: string) => void;
  onCopyNote?: (noteId: string) => void;
  // Mobile view-options menu is triggered from the app header (controlled here).
  optionsMenuOpen?: boolean;
  onOptionsMenuOpenChange?: (open: boolean) => void;
  // Report whether any non-default view option is active (drives the header dot).
  onViewOptionsActiveChange?: (active: boolean) => void;
}

// Export helpers for use in sidebar
export { extractTags, extractPlainText };


const EMPTY_TAGS: Set<string> = new Set();
const EMPTY_SKILLS: Set<string> = new Set();
export type BacklinkRef = { id: string; snippet: string };
const EMPTY_BACKLINKS: ReadonlyArray<BacklinkRef> = [];
const BACKLINK_RE = /note:\/\/([a-zA-Z0-9_-]+)/g;

// Cold-load placeholder — a few note-shaped shimmer rows so the feed reads as
// "loading" rather than "empty" while the initial decrypt is in flight.
const FeedSkeleton = () => (
  <div className="feed-skeleton" aria-hidden="true" style={{ padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: '22px' }}>
    {[0, 1, 2, 3, 4].map(i => (
      <div key={i} className="sn-skel-card" style={{ display: 'flex', flexDirection: 'column', gap: '10px', paddingBottom: '22px', borderBottom: '1px solid var(--line)' }}>
        <div className="sn-skel-bar" style={{ height: '14px', width: `${68 - (i % 3) * 14}%` }} />
        <div className="sn-skel-bar" style={{ height: '10px', width: `${92 - (i % 2) * 16}%`, opacity: 0.75 }} />
        <div className="sn-skel-bar" style={{ height: '10px', width: '40%', opacity: 0.6 }} />
        <div className="sn-skel-bar" style={{ height: '20px', width: '64px', marginTop: '4px', borderRadius: 'var(--radius)' }} />
      </div>
    ))}
  </div>
);

// ─── Feed ─────────────────────────────────────────────────────────────
export const Feed = ({
  rootNotes,
  parentId = null,
  feedId = null,
  localNpub = '',
  myRole = 'owner',
  onNoteClick,
  onOpenGraph,
  replyingToId,
  editingNote,
  onStartReply,
  onCancelReply,
  onSubmitReply,
  onStartEdit,
  onCancelEdit,
  onSubmitEdit,
  searchQuery = '',
  selectedTags = EMPTY_TAGS,
  selectedSkills = EMPTY_SKILLS,
  selectedDate = null,
  statusFilter = null,
  onResetFilters,
  onStartPomodoro,
  onCopyNote,
  optionsMenuOpen = false,
  onOptionsMenuOpenChange,
  onViewOptionsActiveChange,
}: FeedProps) => {
  const canWrite = myRole !== 'reader';
  const canEditOwn = myRole !== 'reader';
  const canEditAll = myRole === 'owner' || myRole === 'admin';
  const db = useDB();
  const { encrypt, decrypt, encryptForFeed, decryptForFeed } = useCrypto();

  // Feed-aware encrypt/decrypt helpers — memoised so NoteCard memo holds.
  const feedEncrypt = useCallback(
    (text: string) => feedId ? encryptForFeed(text, feedId) : encrypt(text),
    [feedId, encryptForFeed, encrypt]
  );
  const feedDecrypt = useCallback(
    (text: string) => feedId ? decryptForFeed(text, feedId) : decrypt(text),
    [feedId, decryptForFeed, decrypt]
  );
  const sharedNotes = parentId ? undefined : rootNotes;
  const threadNotes = useNotes(parentId, feedId, !sharedNotes);
  const { notes, loading } = sharedNotes ?? threadNotes;
  const parentRef = useRef<HTMLDivElement>(null);

  const [draggedId, setDraggedId] = useState<string | null>(null);
  const draggedIdRef = useRef<string | null>(null);
  const setDraggedIdBoth = (id: string | null) => { draggedIdRef.current = id; setDraggedId(id); };
  type DragOver = { id: string; zone: 'sibling' | 'child' } | null;
  const [dragOverInfo, setDragOverInfo] = useState<DragOver>(null);
  // Mirror dragOverInfo into a ref SYNCHRONOUSLY. onDrop / touch onEnd read this
  // ref; relying on a post-render useEffect to sync it loses fast drags (the
  // last dragover/touchmove and the drop land in the same frame → stale null →
  // drop silently does nothing). Always write through this setter.
  const dragOverInfoRef = useRef<DragOver>(null);
  const setDragOverInfoBoth = (next: DragOver | ((prev: DragOver) => DragOver)) => {
    const resolved = typeof next === 'function' ? (next as (p: DragOver) => DragOver)(dragOverInfoRef.current) : next;
    dragOverInfoRef.current = resolved;
    setDragOverInfo(resolved);
  };
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
  // Mobile only: hide the sticky toolbar while scrolling down, reveal on scroll
  // up / near top — keeps the reading view uncluttered (zen). Desktop ignores it.
  const [toolbarHidden, setToolbarHidden] = useState(false);
  const [expandedNoteId, setExpandedNoteId] = useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkAction, setBulkAction] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; noteId: string } | null>(null);

  const [sortMode, setSortMode] = useState<'default' | 'date' | 'status' | 'created'>('default');
  const [groupMode, setGroupMode] = useState<'none' | 'date' | 'status'>('none');
  const [viewMode, setViewMode] = useState<'feed' | 'kanban'>('feed');
  // Keyboard selection cursor (j/k). Highlight rendered as an overlay in the
  // virtualized list; `e` edits the selected note.
  const [kbdSelectedId, setKbdSelectedId] = useState<string | null>(null);
  const [questsOnly, setQuestsOnly] = useState(false);

  // ── Mobile: fold the view-options toolbar into a bottom-sheet menu ──
  const [isMobile, setIsMobile] = useState(
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 640px)').matches : false
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 640px)');
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const closeOptionsMenu = useCallback(() => onOptionsMenuOpenChange?.(false), [onOptionsMenuOpenChange]);

  // Any non-default view option → drives the header hamburger's active dot.
  const anyViewOption = viewMode !== 'feed' || questsOnly || groupMode !== 'none' || sortMode !== 'default' || collapsedIds.size > 0;
  const waitingForFullView = loading && Boolean(searchQuery || selectedTags.size || selectedSkills.size || selectedDate || statusFilter || anyViewOption);
  useEffect(() => {
    if (feedId && !waitingForFullView && (notes.length > 0 || !loading)) recordUnlockedFeedReady();
  }, [feedId, waitingForFullView, notes.length, loading]);
  useEffect(() => { onViewOptionsActiveChange?.(anyViewOption); }, [anyViewOption, onViewOptionsActiveChange]);

  // ── Touch drag-and-drop (mobile) ─────────────────────────────────
  const touchDragId = useRef<string | null>(null);
  const [touchDragActive, setTouchDragActive] = useState(false);
  const [touchGhostPos, setTouchGhostPos] = useState({ x: 0, y: 0 });
  const [touchGhostText, setTouchGhostText] = useState('');

  // ── Shared drop-target resolution ────────────────────────────────
  // Hit-tests by viewport coordinates rather than by event target, because the
  // autoscroll loop has to re-run this on a *stationary* pointer: cards slide
  // under the finger/cursor as the list moves, and nothing else would notice.
  //
  // `zoneRatio` splits the card horizontally — left part drops as a sibling,
  // right part nests as a child (see the ratio constants at module scope).
  const resolveDropTarget = useCallback((x: number, y: number, zoneRatio: number): DragOver => {
    const els = document.elementsFromPoint(x, y);
    const noteEl = els.find(el =>
      (el as HTMLElement).dataset?.noteId &&
      (el as HTMLElement).dataset.noteId !== draggedIdRef.current
    ) as HTMLElement | null;
    if (!noteEl) return null;
    const targetId = noteEl.dataset.noteId!;
    const rect = noteEl.getBoundingClientRect();
    const zone: 'sibling' | 'child' = (x - rect.left) < rect.width * zoneRatio ? 'sibling' : 'child';
    return { id: targetId, zone };
  }, []);

  /** Preserve object identity when the target hasn't actually changed. */
  const applyDropTarget = useCallback((next: DragOver) => {
    setDragOverInfoBoth(prev =>
      prev && next && prev.id === next.id && prev.zone === next.zone ? prev : next
    );
  }, []);

  // Only one drag runs at a time, so a single autoscroll instance serves both
  // the mouse and touch paths; the active path records its zone ratio here.
  const dragZoneRatioRef = useRef(MOUSE_ZONE_RATIO);
  const autoscroll = useDragAutoscroll({
    getScrollElement: () => document.querySelector('.main-content'),
    onScrollStep: (x, y) => applyDropTarget(resolveDropTarget(x, y, dragZoneRatioRef.current)),
  });

  // Teardown for the window-level listeners a mouse drag installs. Held in a
  // ref so dragend / drop / a new drag can each safely tear down the previous
  // one. Declared here because handleNcDrop (defined further down) depends on it.
  const mouseDragTeardownRef = useRef<(() => void) | null>(null);
  // Same role for the touch path — see handleTouchDragStart.
  const touchDragTeardownRef = useRef<(() => void) | null>(null);
  const endMouseDrag = useCallback(() => {
    mouseDragTeardownRef.current?.();
    mouseDragTeardownRef.current = null;
  }, []);

  const handleTouchDragStart = (
    noteId: string,
    startTouch: { clientX: number; clientY: number; identifier: number },
  ) => {
    // A second finger landing on another card's drag handle must not stack a
    // second set of window listeners on top of the first drag's.
    touchDragTeardownRef.current?.();
    touchDragId.current = noteId;
    setDraggedIdBoth(noteId);
    setTouchDragActive(true);
    setTouchGhostPos({ x: startTouch.clientX, y: startTouch.clientY });
    const noteItem = visibleNotes.find(n => n.type === 'note' && n.note?.id === noteId);
    if (noteItem && noteItem.type === 'note') {
      setTouchGhostText(extractPlainText(noteItem.note.content).slice(0, 60) || '...');
    }
    if (navigator.vibrate) navigator.vibrate(40);

    // touchmove is preventDefault'd below, so the list can't scroll natively —
    // the autoscroll loop is the only way to reach an off-screen target.
    dragZoneRatioRef.current = TOUCH_ZONE_RATIO;
    autoscroll.start();
    autoscroll.move(startTouch.clientX, startTouch.clientY);

    // The drag belongs to the finger that started it. Reading `touches[0]` let
    // a second finger anywhere on screen steer the drag, and let any finger
    // lifting commit it. `once: true` on the end listeners made that worse: a
    // stranger's touchend consumed the listener and stranded the drag.
    const dragTouchId = startTouch.identifier;
    const ownTouch = (list: TouchList) => {
      for (let i = 0; i < list.length; i++) {
        if (list[i].identifier === dragTouchId) return list[i];
      }
      return null;
    };

    const onMove = (ev: TouchEvent) => {
      const t = ownTouch(ev.touches);
      if (!t) return;
      ev.preventDefault(); // requires { passive: false } — set below
      setTouchGhostPos({ x: t.clientX, y: t.clientY });
      autoscroll.move(t.clientX, t.clientY);
      applyDropTarget(resolveDropTarget(t.clientX, t.clientY, TOUCH_ZONE_RATIO));
    };

    /** Drop the listeners and the ghost. The drop itself is the caller's job. */
    const teardown = () => {
      autoscroll.stop();
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onEnd);
      window.removeEventListener('touchcancel', onCancel);
      touchDragTeardownRef.current = null;
      touchDragId.current = null;
      setTouchDragActive(false);
    };

    const clearDragState = () => {
      setDraggedIdBoth(null);
      setDragOverInfoBoth(null);
    };

    const onCancel = (ev: TouchEvent) => {
      if (!ownTouch(ev.changedTouches)) return;
      teardown();
      clearDragState();
    };

    const onEnd = (ev: TouchEvent) => {
      if (!ownTouch(ev.changedTouches)) return;
      const info = dragOverInfoRef.current;
      teardown();
      if (!info) { clearDragState(); return; }
      // Same path as the mouse drop: handleDrop owns the ancestry check, the
      // reparent and the sort-key maths. This used to be a second copy of all
      // three, free to drift from the original — and it had.
      handleDrop(info.id, info.zone)
        .then(() => { if (navigator.vibrate) navigator.vibrate(30); })
        .catch(err => console.error('touch drop failed', err))
        .finally(clearDragState);
    };

    touchDragTeardownRef.current = teardown;
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onEnd);
    window.addEventListener('touchcancel', onCancel);
  };

  // Deleting a note takes its whole branch with it (deleteWithChildren below),
  // and a collapsed branch hides how much that is — so the confirmation has to
  // count it out loud instead of letting the user find out afterwards.
  const childrenMap = React.useMemo(() => {
    const m = new Map<string, string[]>();
    for (const n of notes) {
      if (!n.parent_id) continue;
      const arr = m.get(n.parent_id);
      if (arr) arr.push(n.id); else m.set(n.parent_id, [n.id]);
    }
    return m;
  }, [notes]);

  /**
   * Every note a delete of `rootIds` would take: the roots plus all their
   * descendants. The `has` check is the cycle guard — CRDT sync from two
   * devices can produce a cyclic parent chain (see filteredNotes), which would
   * otherwise spin this walk forever.
   */
  const collectDeleteSet = useCallback((rootIds: string[]) => {
    const all = new Set<string>(rootIds);
    const stack = [...rootIds];
    while (stack.length) {
      for (const child of childrenMap.get(stack.pop()!) ?? []) {
        if (all.has(child)) continue;
        all.add(child);
        stack.push(child);
      }
    }
    return all;
  }, [childrenMap]);

  /** How many extra notes a delete of `rootIds` sweeps up beyond the roots. */
  const countExtra = useCallback(
    (rootIds: string[]) => Math.max(0, collectDeleteSet(rootIds).size - rootIds.length),
    [collectDeleteSet]
  );

  // Deletes whole branches and wipes their text (see db/noteDeletion.ts); the
  // toast's «Вернуть» puts back the ciphertext deleteBranches handed us.
  const deleteAndOfferUndo = async (rootIds: string[], message: (n: number) => string) => {
    const deleted = await deleteBranches(
      db, rootIds,
      rowFeedId => text => rowFeedId ? encryptForFeed(text, rowFeedId) : encrypt(text),
    );
    if (!deleted.length) return;
    showToast(message(deleted.length), 'success', {
      label: 'Вернуть',
      onClick: () => {
        restoreNotes(db, deleted).catch(err => showToast('Не удалось вернуть: ' + String(err), 'error'));
      },
    });
  };

  const handleDeleteNote = async (id: string) => {
    setDeleteConfirmId(null);
    await deleteAndOfferUndo([id], n => n > 1
      ? `Удалено ${n} ${pluralRu(n, ['шиф', 'шифа', 'шифов'])} (ветка целиком)`
      : 'Шиф удалён');
  };

  const handleBulkDelete = async () => {
    const ids = [...selectedIds];
    setSelectedIds(new Set());
    setBulkAction(null);
    await deleteAndOfferUndo(ids, n => `Удалено ${n} ${pluralRu(n, ['шиф', 'шифа', 'шифов'])}`);
  };

  const openContextMenu = useCallback((e: React.MouseEvent, noteId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, noteId });
  }, []);

  const openContextMenuAt = useCallback((x: number, y: number, noteId: string) => {
    setContextMenu({ x, y, noteId });
  }, []);

  const closeContextMenu = () => setContextMenu(null);

  // Swipe-right on a card opens the editor. Same permission gate as the
  // context menu's "Редактировать" — a reader's swipe must be a no-op.
  const startEditById = useCallback((noteId: string) => {
    const note = notes.find(n => n.id === noteId);
    if (!note) return;
    const isOwn = note.author_id === localNpub;
    if (!(canEditAll || (canEditOwn && isOwn))) return;
    onStartEdit?.(note);
  }, [notes, localNpub, canEditAll, canEditOwn, onStartEdit]);

  const toggleCollapse = useCallback((noteId: string) => {
    setCollapsedIds(prev => {
      const next = new Set(prev);
      if (next.has(noteId)) next.delete(noteId); else next.add(noteId);
      return next;
    });
  }, []);

  // ── Pre-parse properties + plain text once (reused by filter & sort) ──
  // Computed directly from the already-decrypted note data — intentionally NOT
  // using the module-level parseCache, which can return stale props={} when a
  // shared-feed note's first decryption fails (FEK not yet loaded) and the
  // parseCache locks in the bad result for the same updated_at.
  //
  // Incremental: entries whose updated_at hasn't changed are reused as-is,
  // so editing one note doesn't trigger O(n) JSON.parse + extractPlainText.
  type ParsedEntry = { props: any; text: string; updated_at: number };
  const parsedCacheRef = useRef(new Map<string, ParsedEntry>());
  const parsedCache = React.useMemo(() => {
    const prev = parsedCacheRef.current;
    const next = new Map<string, ParsedEntry>();
    for (const note of notes) {
      const cached = prev.get(note.id);
      if (cached && cached.updated_at === note.updated_at) {
        next.set(note.id, cached);
      } else {
        let props: any = {};
        try { props = JSON.parse(note.properties || '{}'); } catch { /* keep empty */ }
        next.set(note.id, { props, text: extractPlainText(note.content).toLocaleLowerCase(), updated_at: note.updated_at });
      }
    }
    parsedCacheRef.current = next;
    return next;
  }, [notes]);

  // Finished pomodoro sessions per task, for the «Оценка» chip.
  const sessionsByTask = React.useMemo(
    () => countSessionsByTask(notes.map((n: any) => ({ parentId: n.parent_id, props: parsedCache.get(n.id)?.props }))),
    [notes, parsedCache],
  );

  const feedAllTags = React.useMemo(() => {
    const s = new Set<string>();
    for (const { text } of parsedCache.values()) {
      const m = text.match(/#[\wЀ-ӿ][\wЀ-ӿ0-9_]*/gi) || [];
      m.forEach((t: string) => s.add(t.toLowerCase()));
    }
    return [...s].sort();
  }, [parsedCache]);

  React.useEffect(() => {
    (window as any).__feedAllTags = feedAllTags;
    return () => { (window as any).__feedAllTags = []; };
  }, [feedAllTags]);

  // Backlinks per note, scoped to the current feed (notes is already feed-filtered).
  // A backlink target outside the current feed is skipped so we don't link to
  // notes the user can't see here.
  //
  // Stabilized: after computing new arrays, compare with previous result by value.
  // If backlinks for a target are identical, reuse the old array reference so
  // NoteCard's prev.backlinks === next.backlinks holds and memo skips the re-render.
  const backlinksMapRef = useRef(new Map<string, BacklinkRef[]>());
  const backlinksMap = React.useMemo(() => {
    const prev = backlinksMapRef.current;
    const validIds = new Set(notes.map(n => n.id));
    const m = new Map<string, BacklinkRef[]>();
    for (const n of notes) {
      const content = n.content || '';
      BACKLINK_RE.lastIndex = 0;
      const targets = new Set<string>();
      let match: RegExpExecArray | null;
      while ((match = BACKLINK_RE.exec(content)) !== null) {
        const tid = match[1];
        if (tid !== n.id && validIds.has(tid)) targets.add(tid);
      }
      if (targets.size === 0) continue;
      const snippet = (parsedCache.get(n.id)?.text || '').trim().slice(0, 80);
      for (const tid of targets) {
        const arr = m.get(tid) || [];
        arr.push({ id: n.id, snippet });
        m.set(tid, arr);
      }
    }
    for (const [tid, newArr] of m) {
      const prevArr = prev.get(tid);
      if (prevArr &&
          prevArr.length === newArr.length &&
          prevArr.every((b, i) => b.id === newArr[i].id && b.snippet === newArr[i].snippet)) {
        m.set(tid, prevArr);
      }
    }
    backlinksMapRef.current = m;
    return m;
  }, [notes, parsedCache]);

  // ── Filter by search + tags + date + status ───────────────────────
  const filteredNotes = React.useMemo(() => {
    const q = searchQuery.toLocaleLowerCase().trim();
    const hasSearch = q.length > 0;
    const hasTags = selectedTags.size > 0;
    const hasSkills = selectedSkills.size > 0;
    const hasDate = !!selectedDate;
    const hasStatus = !!statusFilter;
    if (!hasSearch && !hasTags && !hasSkills && !hasDate && !hasStatus && !questsOnly) return notes;

    const matchingIds = new Set<string>();
    for (const note of notes) {
      const cached = parsedCache.get(note.id);
      const text = cached?.text ?? '';
      const searchOk = !hasSearch || text.includes(q);
      const tagOk = !hasTags || [...selectedTags].every(tag => text.includes(tag));
      const skillOk = !hasSkills || (() => {
        const props = cached?.props ?? {};
        return props.skill?.name ? selectedSkills.has(props.skill.name) : false;
      })();
      let dateOk = true;
      if (hasDate) {
        const props = cached?.props ?? {};
        const propsDate = props.date ? props.date.slice(0, 10) : null;
        const createdDate = new Date(note.created_at).toISOString().slice(0, 10);
        dateOk = propsDate === selectedDate || (!propsDate && createdDate === selectedDate);
      }
      let statusOk = true;
      if (hasStatus) {
        const props = cached?.props ?? {};
        if (statusFilter === 'todo') {
          const today = new Date();
          const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
          const noteDate = props.date ? props.date.slice(0, 10) : null;
          statusOk = props.status === 'todo' && !!noteDate && noteDate <= todayStr;
        } else if (statusFilter === 'todo-no-date') {
          statusOk = props.status === 'todo' && !props.date;
        } else if (statusFilter === 'todo-future') {
          const today = new Date();
          const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
          const noteDate = props.date ? props.date.slice(0, 10) : null;
          statusOk = props.status === 'todo' && noteDate && noteDate > todayStr;
        } else if (statusFilter === 'doing') {
          statusOk = props.status === 'doing';
        } else if (statusFilter === 'done') {
          const today = new Date();
          const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
          const completedAt = props.completed_at ? props.completed_at.slice(0, 10) : null;
          statusOk = props.status === 'done' && completedAt === todayStr;
        } else {
          statusOk = props.status === statusFilter;
        }
      }
      // A quest is a task with a skill. Session logs carry a skill too (their
      // XP goes to it) but are records, not quests.
      const p: any = cached?.props ?? {};
      const questOk = !questsOnly || (!!p.skill?.name && p.pomodoro !== true);
      if (searchOk && tagOk && skillOk && dateOk && statusOk && questOk) matchingIds.add(note.id);

    }

    const parentOf = new Map(notes.map(n => [n.id, n.parent_id]));
    const toKeep = new Set<string>();
    for (const id of matchingIds) {
      let curr: string | null = id;
      // `!toKeep.has(curr)` is the cycle guard: a cyclic parent chain (which CRDT
      // sync from two devices can produce — A.parent=B, B.parent=A) would spin
      // this loop forever and freeze the main thread. Stopping at an already-seen
      // node both breaks cycles and skips re-walking shared ancestors.
      while (curr && !toKeep.has(curr)) { toKeep.add(curr); curr = parentOf.get(curr) ?? null; }
    }
    for (const n of notes) {
      if (n.parent_id && toKeep.has(n.parent_id)) toKeep.add(n.id);
    }

    return notes.filter(n => toKeep.has(n.id));
  }, [notes, parsedCache, searchQuery, selectedTags, selectedSkills, selectedDate, statusFilter, questsOnly]);

  const visibleNotes = React.useMemo(() => {
    const base = [...filteredNotes];
    const isFlat = sortMode !== 'default' || groupMode !== 'none';

    if (isFlat) {
      if (sortMode === 'date') {
        base.sort((a, b) => {
          const da = (parsedCache.get(a.id)?.props.date) || '9999-12-31';
          const db_ = (parsedCache.get(b.id)?.props.date) || '9999-12-31';
          return da.localeCompare(db_) || b.created_at - a.created_at;
        });
      } else if (sortMode === 'status') {
        const order: any = { 'doing': 0, 'todo': 1, 'none': 2, 'done': 3, 'archived': 4 };
        base.sort((a, b) => {
          const sa = (parsedCache.get(a.id)?.props.status) || 'none';
          const sb = (parsedCache.get(b.id)?.props.status) || 'none';
          return (order[sa] ?? 2) - (order[sb] ?? 2) || b.created_at - a.created_at;
        });
      } else if (sortMode === 'created') {
        base.sort((a, b) => b.created_at - a.created_at);
      }
    }

    const result: any[] = [];
    if (groupMode === 'status' && isFlat) {
      const groups: any = { 'doing': [], 'todo': [], 'todo-no-date': [], 'none': [], 'done': [], 'archived': [] };
      const labels: any = { 'doing': STATUS_LABEL.doing, 'todo': 'Запланировано', 'todo-no-date': 'Входящие', 'none': 'Заметки', 'done': STATUS_LABEL.done, 'archived': STATUS_LABEL.archived };
      base.forEach(n => {
        const p = parsedCache.get(n.id)?.props ?? {};
        const s = p.status || 'none';
        if (s === 'todo' && !p.date) {
          groups['todo-no-date'].push(n);
        } else if (groups[s]) {
          groups[s].push(n);
        } else {
          groups['none'].push(n);
        }
      });
      ['doing', 'todo', 'todo-no-date', 'none', 'done', 'archived'].forEach(k => {
        if (groups[k].length > 0) {
          result.push({ type: 'header', label: labels[k], count: groups[k].length });
          groups[k].forEach((n: any) => result.push({ type: 'note', note: n }));
        }
      });
    } else if (groupMode === 'date' && isFlat) {
      const groups: Map<string, any[]> = new Map();
      base.forEach(n => {
        const d = (parsedCache.get(n.id)?.props.date) || 'Неразобранные';
        if (!groups.has(d)) groups.set(d, []);
        groups.get(d)!.push(n);
      });
      const sortedDates = [...groups.keys()].sort((a, b) => {
        if (a === 'Неразобранные') return 1;
        if (b === 'Неразобранные') return -1;
        return a.localeCompare(b);
      });
      sortedDates.forEach(d => {
        result.push({ type: 'header', label: d, count: groups.get(d)!.length });
        groups.get(d)!.forEach(n => result.push({ type: 'note', note: n }));
      });
    } else {
      let hidingDepth = -1;
      let hiddenCount = 0;
      for (let i = 0; i < base.length; i++) {
        const note = base[i];
        if (!isFlat && hidingDepth !== -1) {
          if (note.depth <= hidingDepth) {
            const last = result[result.length - 1];
            if (last?.type === 'note') last.collapsedChildCount = hiddenCount;
            hidingDepth = -1;
            hiddenCount = 0;
          } else {
            hiddenCount++;
            continue;
          }
        }
        // `base` is the tree flattened depth-first, so a note has children iff
        // the next entry sits deeper. Cheap to read here; counting descendants
        // for every note would be O(n²) on a big feed.
        const next = base[i + 1];
        const hasChildren = !isFlat && !!next && next.depth > note.depth;
        result.push({
          type: 'note', note, collapsedChildCount: 0,
          hasChildren, isCollapsed: hasChildren && collapsedIds.has(note.id),
        });
        if (!isFlat && collapsedIds.has(note.id)) {
          hidingDepth = note.depth;
          hiddenCount = 0;
        }
      }
      // collapsed section extends to the end of the list
      if (hidingDepth !== -1 && result.length > 0) {
        const last = result[result.length - 1];
        if (last?.type === 'note') last.collapsedChildCount = hiddenCount;
      }
    }
    return result;
  }, [filteredNotes, parsedCache, collapsedIds, sortMode, groupMode]);

  const scrollElRef = useRef<HTMLElement | null>(null);
  const virtualizer = useVirtualizer({
    count: visibleNotes.length,
    getScrollElement: () => {
      if (!scrollElRef.current && typeof document !== 'undefined') {
        scrollElRef.current = document.querySelector('.main-content');
      }
      return scrollElRef.current;
    },
    estimateSize: (i) => {
      if (visibleNotes[i]?.type === 'header') return 32;
      return typeof window !== 'undefined' && window.innerWidth <= 640 ? 140 : 100;
    },
    overscan: typeof window !== 'undefined' && window.innerWidth <= 640 ? 3 : 5,
    // Stable identity per item so React doesn't reuse a NoteCard component
    // for a different note when the filtered list shrinks (e.g. changing a
    // task's status removes it from the current status filter). Without this,
    // key=index causes useState inside NoteCard to keep the previous note's
    // status/date values until the effect runs.
    getItemKey: (i) => {
      const item = visibleNotes[i];
      if (!item) return i;
      return item.type === 'header' ? `h::${item.label}` : item.note.id;
    },
  });

  // Reset scroll + collapsed state whenever a filter activates
  React.useEffect(() => {
    document.querySelector('.main-content')?.scrollTo({ top: 0 });
    virtualizer.scrollToOffset(0);
    if (searchQuery.trim() || selectedDate || statusFilter || selectedTags.size > 0 || selectedSkills.size > 0) {
      setCollapsedIds(prev => prev.size === 0 ? prev : new Set());
    }
  }, [searchQuery, selectedDate, statusFilter, selectedTags, selectedSkills]);

  // Auto-hide the sticky toolbar on scroll (mobile only). Direction-based:
  // scrolling down hides it, scrolling up or returning near the top reveals it.
  React.useEffect(() => {
    const el = document.querySelector('.main-content') as HTMLElement | null;
    if (!el) return;
    const mq = window.matchMedia('(max-width: 640px)');
    let last = el.scrollTop;
    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        if (!mq.matches) { setToolbarHidden(false); last = el.scrollTop; return; }
        const y = el.scrollTop;
        const dy = y - last;
        if (y < 80) setToolbarHidden(false);          // near top — always show
        else if (dy > 6) setToolbarHidden(true);      // scrolling down — hide
        else if (dy < -6) setToolbarHidden(false);    // scrolling up — reveal
        last = y;
      });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);


  React.useEffect(() => {
    (window as any).scrollToNote = (id: string) => {
      const index = visibleNotes.findIndex(n => n.type === 'note' && n.note.id === id);
      if (index !== -1) {
        virtualizer.scrollToIndex(index, { align: 'start' });
        setTimeout(() => {
          const el = parentRef.current?.querySelector(`[data-note-id="${id}"]`) as HTMLElement;
          if (el) {
            el.style.transition = 'background 0.5s';
            el.style.background = 'var(--bg-active)';
            setTimeout(() => { el.style.background = ''; }, 1000);
          }
        }, 100);
      } else {
        onNoteClick?.(id);
      }
    };
  }, [visibleNotes, virtualizer, onNoteClick]);

  // ── Feed-scoped hotkey commands ────────────────────────────────────────
  const moveKbdSelection = React.useCallback((dir: 1 | -1) => {
    const ids = visibleNotes.flatMap((v: any) => (v.type === 'note' ? [v.note.id] : []));
    if (ids.length === 0) return;
    const cur = kbdSelectedId ? ids.indexOf(kbdSelectedId) : -1;
    const nextId = cur === -1
      ? (dir === 1 ? ids[0] : ids[ids.length - 1])
      : ids[Math.min(ids.length - 1, Math.max(0, cur + dir))];
    setKbdSelectedId(nextId);
    const vIndex = visibleNotes.findIndex((v: any) => v.type === 'note' && v.note.id === nextId);
    if (vIndex !== -1) virtualizer.scrollToIndex(vIndex, { align: 'center' });
  }, [visibleNotes, virtualizer, kbdSelectedId]);

  useCommand('nav.down', () => moveKbdSelection(1));
  useCommand('nav.up', () => moveKbdSelection(-1));
  useCommand('note.openEdit', () => {
    if (!kbdSelectedId) return;
    const item = visibleNotes.find((v: any) => v.type === 'note' && v.note.id === kbdSelectedId);
    if (item && item.type === 'note') onStartEdit?.(item.note);
  });
  useCommand('view.toggleKanban', () => {
    const next = viewMode === 'feed' ? 'kanban' : 'feed';
    setViewMode(next);
    if (next === 'kanban') setGroupMode('none');
  });
  useCommand('note.collapseAll', () => {
    setCollapsedIds(prev => (prev.size > 0 ? new Set() : new Set(notes.map(n => n.id))));
  });

  // Stable across renders — reads drag state from refs so NoteCard's onDrop
  // callback can also be a stable useCallback (key for memo-ing 3000+ cards).
  const handleDrop = useCallback(async (targetId: string, zone: 'sibling' | 'child') => {
    const dragged = draggedIdRef.current;
    if (!dragged || dragged === targetId) return;
    if (await isInBranchOf(db, dragged, targetId)) {
      showToast('Нельзя перетащить шиф внутрь самого себя!', 'error');
      setDraggedIdBoth(null); setDragOverInfoBoth(null);
      return;
    }
    if (zone === 'child') {
      await db.exec(`UPDATE notes SET parent_id = ? WHERE id = ?`, [targetId, dragged]);
    } else {
      const [targetRow] = await db.execA(`SELECT parent_id, sort_key FROM notes WHERE id = ?`, [targetId]);
      if (targetRow) {
        const parentId = targetRow[0];
        const targetKey = targetRow[1] ?? '';
        const [nextRow] = await db.execA(
          `SELECT sort_key FROM notes WHERE parent_id IS ? AND sort_key > ? AND is_deleted = 0 ORDER BY sort_key ASC LIMIT 1`,
          [parentId, targetKey]
        );
        const newKey = sortKeyBetween(targetKey, nextRow?.[0] ?? null);
        await db.exec(`UPDATE notes SET parent_id = ?, sort_key = ? WHERE id = ?`, [parentId, newKey, dragged]);
      }
    }
    setDraggedIdBoth(null); setDragOverInfoBoth(null);
  }, [db]);

  const handleNcDrop = useCallback((e: React.DragEvent, id: string) => {
    e.preventDefault();
    endMouseDrag();
    // Read the ref (kept current synchronously by setDragOverInfoBoth) so a
    // fast drag whose final dragover and drop land in the same frame still
    // resolves the zone instead of dropping into a stale null.
    const info = dragOverInfoRef.current;
    if (info) handleDrop(id, info.zone);
  }, [handleDrop, endMouseDrag]);

  // Stable callbacks for NoteCard (avoids re-render from new function refs)
  const handleNcDragStart = useCallback((e: React.DragEvent, id: string) => {
    setDraggedIdBoth(id); e.dataTransfer.effectAllowed = 'move';

    // NoteCard's onDragOver only fires over a card — not in the gaps between
    // them and not at the container's edges, which is exactly where autoscroll
    // is needed. So track the cursor at the window level for the drag's duration.
    endMouseDrag();
    dragZoneRatioRef.current = MOUSE_ZONE_RATIO;
    // Read-only: calling preventDefault here would make the whole page a valid
    // drop target and hijack drops meant for the cards.
    const onWindowDragOver = (ev: DragEvent) => autoscroll.move(ev.clientX, ev.clientY);
    // Canonical end of a drag — fires on a successful drop, a drop into
    // nowhere, and on Esc alike.
    const onWindowDragEnd = () => endMouseDrag();
    window.addEventListener('dragover', onWindowDragOver);
    window.addEventListener('dragend', onWindowDragEnd);
    mouseDragTeardownRef.current = () => {
      autoscroll.stop();
      window.removeEventListener('dragover', onWindowDragOver);
      window.removeEventListener('dragend', onWindowDragEnd);
    };
    autoscroll.start();
    autoscroll.move(e.clientX, e.clientY);
  }, [endMouseDrag]);
  const handleNcDragOver = useCallback((e: React.DragEvent, id: string) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const zone: 'sibling' | 'child' = (e.clientX - rect.left) < rect.width * MOUSE_ZONE_RATIO ? 'sibling' : 'child';
    setDragOverInfoBoth(prev => prev?.id === id && prev?.zone === zone ? prev : { id, zone });
  }, []);
  const handleNcDragLeave = useCallback(() => setDragOverInfoBoth(null), []);
  const handleNcDragEnd = useCallback(() => {
    endMouseDrag();
    setDraggedIdBoth(null); setDragOverInfoBoth(null);
  }, [endMouseDrag]);
  const handleNcExpandNote = useCallback((id: string) => {
    if (window.innerWidth <= 640) {
      const n = notes.find(nn => nn.id === id);
      if (n && onStartEdit) { onStartEdit(n); return; }
    }
    // Clear inline edit state before opening NoteModal — otherwise the card
    // stays in edit mode after the modal closes and requires a second save.
    onCancelEdit?.();
    setExpandedNoteId(id);
  }, [notes, onStartEdit, onCancelEdit]);

  // Global filters and alternative sort orders need the complete dataset.
  if (waitingForFullView) return <FeedSkeleton />;
  if (notes.length === 0) {
    // Cold load: notes are still being fetched/decrypted — show a skeleton
    // instead of the "empty feed" message so it doesn't look broken/empty.
    if (loading) return <FeedSkeleton />;
    return <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>Пусто. Напиши что-нибудь первым!</div>;
  }

  const ConfirmModal = ({ text, warning, confirmLabel = 'Удалить', onConfirm, onCancel }: { text: string; warning?: string; confirmLabel?: string; onConfirm: () => void; onCancel: () => void }) => (
    <div onClick={onCancel} style={{ position: 'fixed', inset: 0, zIndex: 3000, background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', paddingTop: 'env(safe-area-inset-top, 0px)', paddingBottom: 'env(safe-area-inset-bottom, 0px)', paddingLeft: 'env(safe-area-inset-left, 0px)', paddingRight: 'env(safe-area-inset-right, 0px)' }}>
      <div data-modal-panel onClick={e => e.stopPropagation()} style={{ background: 'var(--card-bg)', border: '1px solid var(--border)', borderRadius: '12px', padding: '24px', width: '300px', backdropFilter: 'blur(12px)', display: 'flex', flexDirection: 'column', gap: '16px', boxSizing: 'border-box' }}>
        <div style={{ fontSize: '0.95rem', color: 'var(--text-main)', lineHeight: 1.5 }}>{text}</div>
        {warning && (
          <div style={{
            display: 'flex', gap: '8px', alignItems: 'flex-start',
            background: 'rgba(239,68,68,0.12)',
            border: '1px solid var(--sn-danger, #f87171)',
            borderRadius: '8px', padding: '10px 12px',
            fontSize: '0.85rem', lineHeight: 1.45,
            color: 'var(--sn-danger, #f87171)', fontWeight: 600,
          }}>
            <IconTrash size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
            <span>{warning}</span>
          </div>
        )}
        <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
          <button onClick={onCancel} style={{ background: 'transparent', border: '1px solid var(--border)', color: 'var(--text-muted)', borderRadius: '6px', padding: '6px 16px', cursor: 'pointer', fontSize: '0.82rem' }}>Отмена</button>
          <button onClick={onConfirm} style={{ background: 'rgba(239,68,68,0.2)', border: '1px solid rgba(239,68,68,0.4)', color: '#f87171', borderRadius: '6px', padding: '6px 16px', cursor: 'pointer', fontWeight: 700, fontSize: '0.82rem' }}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );

  // ── Toolbar controls, extracted so they render either inline (desktop)
  //    or inside the mobile options bottom-sheet — single source of truth.
  const collapseControl = (
    <div style={{ display: 'flex', alignItems: 'center', background: 'var(--bg-hover)', borderRadius: 'var(--radius)', padding: '2px', border: '1px solid var(--line)' }}>
      <button onClick={() => { if (collapsedIds.size > 0) setCollapsedIds(new Set()); else setCollapsedIds(new Set(notes.map(n => n.id))); }}
        style={{ background: 'var(--bg)', color: 'var(--text)', border: 'none', padding: '4px 8px', borderRadius: '4px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.7rem', fontWeight: 600, boxShadow: '0 1px 3px rgba(0,0,0,0.1)', transition: 'all 0.1s', fontFamily: 'var(--font-body)' }}>
        {collapsedIds.size > 0 ? 'Развернуть всё' : 'Свернуть всё'}
      </button>
    </div>
  );

  const resetFilterControl = (searchQuery.trim() || selectedTags.size > 0 || selectedSkills.size > 0 || selectedDate || statusFilter) && onResetFilters ? (
    <button
      onClick={onResetFilters}
      style={{
        background: 'var(--accent-bg)', border: '1px solid rgba(74,124,240,0.25)',
        borderRadius: 'var(--radius)', color: 'var(--accent)',
        fontSize: '0.7rem', fontWeight: 600, padding: '4px 10px',
        cursor: 'pointer', fontFamily: 'var(--font-body)',
        display: 'flex', alignItems: 'center', gap: '5px',
        transition: 'all 0.1s', flexShrink: 0,
      }}
    >
      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      Сбросить фильтр
    </button>
  ) : null;

  const viewModeControl = (
    <div className="sn-viewmode-group" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg-hover)', borderRadius: 'var(--radius)', padding: '2px', border: '1px solid var(--line)', flexShrink: 0 }}>
      {([
        { id: 'feed',   label: 'Лента',  icon: <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg> },
        { id: 'kanban', label: 'Канбан', icon: <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="5" height="16" rx="1"/><rect x="10" y="4" width="5" height="16" rx="1"/><rect x="17" y="4" width="4" height="16" rx="1"/></svg> },
      ] as const).map(opt => (
        <button
          key={opt.id}
          className="sn-viewmode-btn"
          data-active={viewMode === opt.id ? '1' : '0'}
          onClick={() => { setViewMode(opt.id); if (opt.id === 'kanban') setGroupMode('none'); }}
          style={{
            background: viewMode === opt.id ? 'var(--accent-bg)' : 'transparent',
            color: viewMode === opt.id ? 'var(--accent)' : 'var(--text-faint)',
            border: viewMode === opt.id ? '1px solid rgba(74,124,240,0.25)' : '1px solid transparent',
            padding: '4px 8px', borderRadius: '4px', cursor: 'pointer',
            display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.7rem',
            fontWeight: viewMode === opt.id ? 600 : 400,
            boxShadow: 'none',
            transition: 'all 0.1s',
          }}
        >
          {opt.icon}
          <span className="feed-toolbar-label">{opt.label}</span>
        </button>
      ))}
    </div>
  );

  const questsControl = (
    <button
      className="sn-quests-btn"
      data-active={questsOnly ? '1' : '0'}
      onClick={() => setQuestsOnly(v => !v)}
      style={{
        background: questsOnly ? 'var(--accent-bg)' : 'var(--bg-hover)',
        color: questsOnly ? 'var(--accent)' : 'var(--text-faint)',
        border: questsOnly ? '1px solid rgba(74,124,240,0.25)' : '1px solid var(--line)',
        borderRadius: 'var(--radius)',
        padding: '4px 8px',
        cursor: 'pointer',
        fontSize: '0.7rem',
        fontWeight: questsOnly ? 600 : 400,
        display: 'flex',
        alignItems: 'center',
        gap: '4px',
        transition: 'all 0.1s',
        flexShrink: 0,
      }}
    >
      🎯 <span className="feed-toolbar-label">Квесты</span>
    </button>
  );

  const groupingControl = viewMode === 'feed' ? (
    <SnSelect
      value={groupMode}
      onChange={(v) => { setGroupMode(v as any); setSortMode('default'); }}
      options={[
        { value: 'none', label: 'По умолчанию' },
        { value: 'status', label: 'По статусам' },
        { value: 'date', label: 'По датам' },
      ]}
      style={{ color: groupMode !== 'none' ? 'var(--text)' : 'var(--text-sub)', fontWeight: groupMode !== 'none' ? 600 : 400 }}
      minWidth={140}
    />
  ) : null;

  const sortingControl = viewMode === 'feed' && groupMode !== 'none' ? (
    <SnSelect
      value={sortMode}
      onChange={(v) => setSortMode(v as any)}
      options={[
        { value: 'default', label: 'Сортировка: по умолчанию' },
        { value: 'created', label: 'По дате создания' },
        { value: 'date', label: 'По дате задачи' },
        { value: 'status', label: 'По статусу' },
      ]}
      minWidth={200}
    />
  ) : null;

  return (
    <>
      {expandedNoteId && (
        <Suspense fallback={null}>
          <NoteModal noteId={expandedNoteId} onClose={() => setExpandedNoteId(null)} />
        </Suspense>
      )}

      {!loading && deleteConfirmId && (() => {
        const extra = countExtra([deleteConfirmId]);
        return (
          <ConfirmModal
            text="Удалить этот шиф?"
            warning={extra > 0
              ? `Вместе с ним удалится вся ветка — ещё ${extra} ${pluralRu(extra, ['ответ', 'ответа', 'ответов'])}.`
              : undefined}
            confirmLabel={extra > 0 ? 'Удалить ветку' : 'Удалить'}
            onConfirm={() => handleDeleteNote(deleteConfirmId)}
            onCancel={() => setDeleteConfirmId(null)}
          />
        );
      })()}

      {contextMenu && (
        <div
          onClick={closeContextMenu}
          onContextMenu={(e) => e.preventDefault()}
          style={{ position: 'fixed', inset: 0, zIndex: 4000 }}
        >
          <ContextMenuPanel
            originX={contextMenu.x}
            originY={contextMenu.y}
          >
            {(() => {
              const ctxNote = notes.find(n => n.id === contextMenu.noteId);
              const isOwn = !ctxNote || ctxNote.author_id === localNpub;
              const userCanEdit = canEditAll || (canEditOwn && isOwn);
              const userCanDelete = canEditAll || (canEditOwn && isOwn);
              const isPinned = !!ctxNote?.is_pinned;
              // Naming the branch size on the menu item itself, so the stakes
              // are visible before the confirmation, not only inside it.
              const ctxDeleteExtra = countExtra([contextMenu.noteId]);

              // ── Icon row: frequent actions ──────────────────────────
              // Reply lives as a chip on the card itself — not in this menu.
              const quickActions: { icon: React.ReactNode; label: string; action: () => void }[] = [
                ...(userCanEdit ? [{ icon: <IconEdit size={16}/>, label: 'Редактировать', action: () => { if (ctxNote) onStartEdit?.(ctxNote); closeContextMenu(); } }] : []),
                ...(canWrite ? [{ icon: <IconPin size={16}/>, label: isPinned ? 'Открепить' : 'Закрепить', action: async () => { await db.exec(`UPDATE notes SET is_pinned = ? WHERE id = ?`, [isPinned ? 0 : 1, contextMenu.noteId]); showToast(isPinned ? 'Шиф откреплён' : 'Шиф закреплён', 'success'); closeContextMenu(); } }] : []),
                ...(onStartPomodoro ? [{ icon: <IconTimer size={16}/>, label: 'Помодоро', action: () => { const note = notes.find(n => n.id === contextMenu.noteId); const title = note ? extractPlainText(note.content).slice(0, 60) || 'Задача' : 'Задача'; onStartPomodoro(contextMenu.noteId, title); closeContextMenu(); } }] : []),
              ];

              // ── Text list: secondary actions ────────────────────────
              type TextItem = { icon: React.ReactNode; text: string; action: () => void; danger?: boolean };
              const textActions: TextItem[] = [
                { icon: <IconChevronRight size={13}/>, text: 'Перейти в ветку', action: () => { onNoteClick?.(contextMenu.noteId); closeContextMenu(); } },
                ...(onOpenGraph ? [{ icon: <IconTarget size={13}/>, text: 'Связи шифа', action: () => { onOpenGraph(contextMenu.noteId); closeContextMenu(); } }] : []),
                { icon: <IconCopy size={13}/>, text: 'Скопировать текст', action: () => { if (ctxNote) { copyNoteToClipboard(feedDecrypt(ctxNote.content)).then(() => showToast('Текст скопирован', 'success')).catch(() => showToast('Не удалось скопировать', 'error')); } closeContextMenu(); } },
                { icon: <IconClipboard size={13}/>, text: 'Скопировать как ссылку', action: () => { if (ctxNote) { const title = extractPlainText(feedDecrypt(ctxNote.content)).slice(0, 80) || ctxNote.id; storePendingBacklink(ctxNote.id, title); } closeContextMenu(); } },
                ...(onCopyNote ? [{ icon: <IconTarget size={13}/>, text: 'Копировать в поток...', action: () => { onCopyNote(contextMenu.noteId); closeContextMenu(); } }] : []),
                ...(userCanDelete ? [{ icon: <IconTrash size={13}/>, text: ctxDeleteExtra > 0 ? `Удалить ветку (${ctxDeleteExtra + 1})` : 'Удалить', action: () => { setDeleteConfirmId(contextMenu.noteId); closeContextMenu(); }, danger: true }] : []),
              ];

              const iconBtn: React.CSSProperties = {
                flex: 1, aspectRatio: '1', display: 'flex', flexDirection: 'column',
                alignItems: 'center', justifyContent: 'center', gap: '4px',
                background: 'transparent', border: '1px solid var(--line)',
                borderRadius: 'var(--radius)', cursor: 'pointer',
                color: 'var(--text-sub)', padding: '8px 4px',
                transition: 'background 0.1s, color 0.1s, border-color 0.1s',
              };

              return (
                <>
                  {/* Icon row */}
                  {quickActions.length > 0 && (
                    <div style={{ display: 'flex', gap: '6px', padding: '10px 10px 6px' }}>
                      {quickActions.map((a, i) => (
                        <button key={i} title={a.label} onClick={a.action} style={iconBtn}
                          onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = 'var(--bg-hover)'; (e.currentTarget as HTMLElement).style.color = 'var(--text)'; (e.currentTarget as HTMLElement).style.borderColor = 'var(--line-strong)'; }}
                          onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = 'transparent'; (e.currentTarget as HTMLElement).style.color = 'var(--text-sub)'; (e.currentTarget as HTMLElement).style.borderColor = 'var(--line)'; }}
                        >
                          {a.icon}
                          <span style={{ fontSize: '0.55rem', letterSpacing: '0.02em', lineHeight: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%', padding: '0 2px' }}>{a.label}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Divider */}
                  <div style={{ height: '1px', background: 'var(--line)', margin: '2px 0' }} />

                  {/* Text list */}
                  <div style={{ padding: '4px 6px 6px' }}>
                    {textActions.map((item, i) => (
                      <button key={i} onClick={item.action} style={{
                        display: 'flex', alignItems: 'center', gap: '8px',
                        width: '100%', textAlign: 'left',
                        background: 'transparent', border: 'none',
                        color: item.danger ? '#f87171' : 'var(--text-sub)',
                        padding: '7px 8px', borderRadius: '6px', cursor: 'pointer',
                        fontSize: '0.82rem', fontFamily: 'inherit',
                        transition: 'background 0.1s, color 0.1s',
                      }}
                      onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = item.danger ? 'rgba(239,68,68,0.1)' : 'var(--bg-hover)'; (e.currentTarget as HTMLElement).style.color = item.danger ? '#f87171' : 'var(--text)'; }}
                      onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = 'transparent'; (e.currentTarget as HTMLElement).style.color = item.danger ? '#f87171' : 'var(--text-sub)'; }}
                      >
                        <span style={{ flexShrink: 0, opacity: 0.7 }}>{item.icon}</span>
                        {item.text}
                      </button>
                    ))}
                  </div>
                </>
              );
            })()}
          </ContextMenuPanel>
        </div>
      )}

      {!loading && bulkAction === 'confirm-delete' && (() => {
        const count = selectedIds.size;
        const extra = countExtra([...selectedIds]);
        return (
          <ConfirmModal
            text={`Удалить ${count} ${pluralRu(count, ['шиф', 'шифа', 'шифов'])}?`}
            warning={extra > 0
              ? `Ветки удаляются целиком — вместе с выделенным удалится ещё ${extra} ${pluralRu(extra, ['ответ', 'ответа', 'ответов'])}.`
              : undefined}
            confirmLabel={extra > 0 ? 'Удалить всё' : 'Удалить'}
            onConfirm={handleBulkDelete}
            onCancel={() => setBulkAction(null)}
          />
        );
      })()}

      {/* Toolbar — desktop always; mobile only when a filter chip needs showing
          (the view-options hamburger now lives in the app header, so an empty
          sticky bar — and its seam-line under content — is gone). */}
      {(!isMobile || resetFilterControl) && (
      <div className={`feed-toolbar${toolbarHidden ? ' feed-toolbar--hidden' : ''}`} style={{ display: 'flex', gap: '8px', marginBottom: '12px', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between', position: 'sticky', top: 0, zIndex: 100, paddingTop: '8px', paddingBottom: '8px', background: 'var(--bg-page)' }}>
        {/* Left group: collapse (desktop) + reset-filter (always visible) */}
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          {!isMobile && collapseControl}
          {resetFilterControl}
        </div>

        {/* Right group: inline controls (desktop only; mobile uses header menu) */}
        {!isMobile && (
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            {viewModeControl}
            {questsControl}
            {groupingControl}
            {sortingControl}
          </div>
        )}
      </div>
      )}

      {/* Mobile: view-options bottom sheet (the folded toolbar), opened from header */}
      {isMobile && optionsMenuOpen && (
        <div
          onClick={closeOptionsMenu}
          style={{ position: 'fixed', inset: 0, zIndex: 3000, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'flex-end' }}
        >
          <div
            data-sn-sheet
            onClick={e => e.stopPropagation()}
            style={{
              width: '100%', background: 'var(--card-bg)', borderTopLeftRadius: '18px', borderTopRightRadius: '18px',
              borderTop: '1px solid var(--line)', boxShadow: '0 -8px 32px rgba(0,0,0,0.45)',
              padding: '8px 18px calc(20px + env(safe-area-inset-bottom, 0px))',
              display: 'flex', flexDirection: 'column', gap: '18px',
            }}
          >
            <div style={{ width: '38px', height: '4px', borderRadius: '2px', background: 'var(--line-strong)', alignSelf: 'center', margin: '4px 0 2px' }} />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: '0.95rem', fontWeight: 600, color: 'var(--text)' }}>Вид потока</span>
              <button onClick={closeOptionsMenu} style={{ background: 'none', border: 'none', color: 'var(--text-faint)', cursor: 'pointer', padding: '4px', display: 'flex', alignItems: 'center' }}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
              </button>
            </div>

            <div className="feed-options-row" style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
              <span style={{ fontSize: '0.74rem', color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Режим</span>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                {viewModeControl}
                {questsControl}
              </div>
            </div>

            {groupingControl && (
              <div className="feed-options-row" style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
                <span style={{ fontSize: '0.74rem', color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Группировка</span>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  {groupingControl}
                  {sortingControl}
                </div>
              </div>
            )}

            <div className="feed-options-row" style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
              <span style={{ fontSize: '0.74rem', color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Ветки</span>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                {collapseControl}
              </div>
            </div>
          </div>
        </div>
      )}

      {viewMode === 'kanban' ? (
        <Suspense fallback={<div style={{ padding: '40px', textAlign: 'center', color: 'var(--text-faint)', fontSize: '0.8rem' }}>загрузка…</div>}>
        <KanbanView
          notes={filteredNotes}
          parsedCache={parsedCache}
          db={db}
          feedEncrypt={feedEncrypt}
          onNoteClick={onNoteClick}
          canWrite={canWrite}
        />
        </Suspense>
      ) : filteredNotes.length === 0 ? (
        <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>Ничего не найдено</div>
      ) : (
        <div ref={parentRef} className="feed-container">
          <div style={{ height: `${virtualizer.getTotalSize()}px`, width: '100%', position: 'relative' }}>
            {virtualizer.getVirtualItems().map((virtualItem) => {
              const item = visibleNotes[virtualItem.index];

              if (item.type === 'header') {
                return (
                  <div
                    key={virtualItem.key}
                    ref={virtualizer.measureElement}
                    data-index={virtualItem.index}
                    style={{
                      position: 'absolute', top: 0, left: 0, width: '100%',
                      transform: `translateY(${virtualItem.start}px)`,
                      padding: '16px 8px 0px 8px',
                      fontSize: '0.72rem',
                      fontWeight: 700,
                      color: 'var(--text-faint)',
                      textTransform: 'uppercase',
                      letterSpacing: '0.08em',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px'
                    }}
                  >
                    <span>{item.label}</span>
                    <span style={{ fontWeight: 400, opacity: 0.6 }}>({item.count})</span>
                    <div style={{ flex: 1, height: '1px', background: 'var(--line)', opacity: 0.5 }} />
                  </div>
                );
              }

              const note = item.note;
              const indent = Math.min(note.depth * 24, 240);
              const isReplying = replyingToId === note.id;
              const isKbdSel = note.id === kbdSelectedId;
              return (
                <React.Fragment key={virtualItem.key}>
                  {isKbdSel && (
                    <div aria-hidden style={{
                      position: 'absolute', left: 0, top: 0, width: '100%',
                      transform: `translateY(${virtualItem.start}px)`,
                      height: `${virtualItem.size}px`,
                      pointerEvents: 'none',
                      outline: '2px solid var(--accent)', outlineOffset: '-3px',
                      borderRadius: '10px', zIndex: 4,
                    }} />
                  )}
                <NoteCard
                  note={note}
                  virtualItem={virtualItem}
                  virtualizer={virtualizer}
                  indent={indent}
                  isReplying={isReplying}
                  editingNoteId={editingNote?.id || null}
                  draggedId={draggedId}
                  dragOverInfo={dragOverInfo}
                  onNoteClick={onNoteClick}
                  openContextMenu={openContextMenu}
                  openContextMenuAt={openContextMenuAt}
                  onStartReply={onStartReply}
                  onDragStart={handleNcDragStart}
                  onDragOver={handleNcDragOver}
                  onDragLeave={handleNcDragLeave}
                  onDrop={handleNcDrop}
                  onDragEnd={handleNcDragEnd}
                  onCancelEdit={onCancelEdit}
                  onSubmitEdit={onSubmitEdit}
                  onCancelReply={onCancelReply}
                  onSubmitReply={onSubmitReply}
                  onExpandNote={handleNcExpandNote}
                  encrypt={feedEncrypt}
                  decrypt={feedDecrypt}
                  db={db}
                  onTouchDragStart={handleTouchDragStart}
                  collapsedChildCount={item.collapsedChildCount ?? 0}
                  hasChildren={!!item.hasChildren}
                  isCollapsed={!!item.isCollapsed}
                  onToggleCollapse={toggleCollapse}
                  onStartEdit={startEditById}
                  backlinks={backlinksMap.get(item.note.id) ?? EMPTY_BACKLINKS}
                  defaultBacklinksOpen={!!parentId}
                  pomodoroSessions={sessionsByTask.get(item.note.id) ?? 0}
                />
                </React.Fragment>
              );
            })}
          </div>
        </div>
      )}


      {/* Touch drag ghost */}
      {touchDragActive && createPortal(
        <div className="sn-portal-drag-ghost" style={{
          position: 'fixed',
          left: touchGhostPos.x - 110,
          top: touchGhostPos.y - 36,
          zIndex: 9999,
          background: 'var(--card-bg)',
          border: '1px solid var(--accent)',
          borderRadius: 'var(--radius)',
          padding: '8px 14px',
          fontSize: '0.82rem',
          color: 'var(--text)',
          maxWidth: '220px',
          opacity: 0.92,
          pointerEvents: 'none',
          boxShadow: '0 8px 24px rgba(0,0,0,0.18)',
          transform: 'rotate(1.5deg)',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          fontFamily: 'var(--font-body)',
        }}>
          {touchGhostText}
        </div>,
        document.body
      )}
    </>
  );
};
