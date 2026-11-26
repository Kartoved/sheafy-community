import React, { useState, useCallback, useRef } from 'react';
import { TweetEditor } from './TiptapEditor';
import { editDraftKeyFor } from '../utils/draftKey';
import { TiptapRender } from '../editor/TiptapViewer';
import { useCrypto } from '../crypto/CryptoContext';
import { IconCheck, IconPin, IconRepeat, IconReply, IconTimer, IconEdit, IconChevronRight } from './icons';
import { CHIP_BASE, CHIP_ACTIVE } from './chipStyle';
import { SnSelect } from './SnSelect';
import { SkillChip, NoteSkill } from './SkillChip';
import { getAllSkillNames } from '../db/notesCache';
import { playDoneSound } from '../utils/skillSound';
import { celebrateDone } from '../utils/doneCelebration';
import { takeFresh } from '../utils/freshNotes';
import { getStreakMultiplier } from '../utils/streakBridge';
import { useRpgMode } from '../hooks/useRpgMode';
import { bumpDoneCount } from './RpgBanner';
import { applyStatusTransition } from '../utils/statusTransition';
import { newNoteId } from '../utils/ids';
import { childNoteStatus } from '../utils/defaultNoteStatus';
import { statusLabel } from '../utils/statusLabels';
import { DatePicker } from './DatePicker';
import { EstimateChip } from './EstimateChip';
import { parseEstimate } from '../utils/pomodoroEstimate';
import { nextRecurrenceProps } from '../utils/recurrence';

const MONTHS_RU = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const DAYS_RU   = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

function formatNoteDate(createdAt: number): string {
  const now = new Date();
  const d   = new Date(createdAt);
  const hh  = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  const time = `${hh}:${min}`;

  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const noteDay   = new Date(d.getFullYear(),   d.getMonth(),   d.getDate()).getTime();
  const diffDays  = Math.round((todayStart - noteDay) / 86400000);

  if (diffDays === 0) return time;
  if (diffDays < 7)  return `${DAYS_RU[d.getDay()]} ${time}`;
  if (d.getFullYear() === now.getFullYear()) return `${d.getDate()} ${MONTHS_RU[d.getMonth()]}`;
  return `${d.getDate()} ${MONTHS_RU[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`;
}

const STATUSES = ['note', 'todo', 'doing', 'done', 'archived'];

// Resting transition for the card. Shared between the JSX style and paintSwipe,
// which has to restore it after switching the transition off mid-gesture.
// How far the card can be dragged; the hint labels are sized to fit inside it.
const SWIPE_MAX = 96;

const CARD_TRANSITION = 'border-color 0.12s, background 0.12s, transform 0.2s cubic-bezier(0.32, 0.72, 0, 1)';

// Stable empty reference so React.memo doesn't see a "new" array each render.
const EMPTY_BACKLINKS: ReadonlyArray<{ id: string; snippet: string }> = [];

const VALID_STATUSES = new Set(['note', 'todo', 'doing', 'done', 'archived']);

// Derive the display status from raw properties, handling legacy formats.
function normalizeStatus(props: any): string {
  if (props.kind === 'note') return 'note';
  const s = props.status;
  if (s && VALID_STATUSES.has(s)) return s;
  // Legacy status='none' or missing: classify by task signals
  if (props.skill || props.recurrence || props.date) return 'todo';
  return 'note';
}

// ── Status chip CSS-variable mappings ───────────────────────────────
const STATUS_TEXT_VAR: Record<string, string> = {
  note:     'var(--text-faint)',
  none:     'var(--text-faint)',
  todo:     'var(--chip-todo-text)',
  doing:    'var(--chip-doing-text)',
  done:     'var(--chip-done-text)',
  archived: 'var(--text-faint)',
};
const STATUS_BG_VAR: Record<string, string> = {
  note:     'var(--bg-hover)',
  none:     'var(--bg-hover)',
  todo:     'var(--chip-todo-bg)',
  doing:    'var(--chip-doing-bg)',
  done:     'var(--chip-done-bg)',
  archived: 'var(--bg-hover)',
};

// ── Inline editable prop chip ───────────────────────────────────────
export function PropChip({
  value, options, onChange,
}: {
  value: string; options: string[]; onChange: (v: string) => void; mono?: boolean;
}) {
  const isStatus = options === STATUSES;
  const color = isStatus ? (STATUS_TEXT_VAR[value] || 'var(--text-sub)') : 'var(--text-sub)';
  const bg    = isStatus ? (STATUS_BG_VAR[value]   || 'var(--bg-hover)') : 'var(--bg-hover)';

  const snOptions = options.map(opt => ({
    value: opt,
    label: isStatus ? statusLabel(opt) : opt,
    color: (isStatus && STATUS_TEXT_VAR[opt]) ? STATUS_TEXT_VAR[opt] : undefined,
  }));

  return (
    <SnSelect
      value={value}
      onChange={onChange}
      options={snOptions}
      style={{
        background: bg,
        color,
        borderColor: 'transparent',
        fontWeight: 600,
        minWidth: '60px',
      }}
      onMouseDown={e => e.stopPropagation()}
      onClick={e => e.stopPropagation()}
      minWidth={100}
    />
  );
}

// ── Completion date chip (read-only) ────────────────────────────────
export function CompletionDateChip({ value }: { value: string }) {
  return (
    <span className="sn-chip" data-chip-kind="done-date" style={{ ...CHIP_BASE, cursor: 'default' }}>
      <IconCheck size={11} /><span>{value}</span>
    </span>
  );
}

// ── Recurrence chip ──────────────────────────────────────────────────
// Value semantics: ''   → off (no recurrence)
//                  '0'  → repeat immediately on done (next instance has no date)
//                  'N>0'→ repeat in N days
export function RecurrenceChip({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [editing, setEditing] = useState(false);
  const parsed = parseInt(value);
  const active = !Number.isNaN(parsed) && parsed >= 0;
  const label = !active ? 'off' : parsed === 0 ? 'сразу' : `${parsed}d`;

  if (editing) {
    return (
      <input
        type="number"
        min="0"
        autoFocus
        className="sn-chip"
        defaultValue={active ? String(parsed) : ''}
        placeholder="дн."
        onBlur={(e) => {
          const raw = e.target.value.trim();
          if (raw === '') { onChange(''); setEditing(false); return; }
          const n = parseInt(raw);
          onChange(!Number.isNaN(n) && n >= 0 ? `${n}` : '');
          setEditing(false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') { setEditing(false); }
        }}
        onClick={e => e.stopPropagation()}
        style={{
          ...CHIP_BASE,
          width: '60px',
          background: 'var(--bg)',
          borderColor: 'var(--line-strong)',
          color: 'var(--text)',
        }}
      />
    );
  }
  const style = active
    ? CHIP_ACTIVE('#6095ed', 'rgba(96, 149, 237, 0.12)', 'rgba(96, 149, 237, 0.30)')
    : CHIP_BASE;
  return (
    <button
      type="button"
      className="sn-chip"
      data-chip-kind="recurrence"
      data-chip-active={active ? '1' : '0'}
      onClick={(e) => { e.stopPropagation(); setEditing(true); }}
      style={style}
      title="Повторяемость: пусто = off, 0 = сразу, N = через N дней"
    ><IconRepeat size={11} /><span>{label}</span></button>
  );
}

interface NoteCardProps {
  note: any;
  virtualItem: any;
  virtualizer: any;
  indent: number;
  isReplying: boolean;
  editingNoteId: string | null;
  draggedId: string | null;
  dragOverInfo: { id: string; zone: 'sibling' | 'child' } | null;

  onNoteClick?: (id: string) => void;
  openContextMenu: (e: React.MouseEvent, id: string) => void;
  openContextMenuAt?: (x: number, y: number, id: string) => void;
  onStartReply?: (id: string) => void;
  onDragStart: (e: React.DragEvent, id: string) => void;
  onDragOver: (e: React.DragEvent, id: string) => void;
  onDragLeave: () => void;
  onDrop: (e: React.DragEvent, id: string) => void;
  onDragEnd: () => void;

  onCancelEdit?: () => void;
  onSubmitEdit?: (id: string, ast: string, propsJson: string) => void;
  onCancelReply?: () => void;
  onSubmitReply?: (id: string, ast: string, propsJson: string) => void;
  onExpandNote?: (id: string) => void;

  encrypt: (s: string) => string;
  decrypt: (s: string) => string;
  db: any;
  onTouchDragStart?: (id: string, touch: { clientX: number; clientY: number; identifier: number }) => void;
  collapsedChildCount?: number;
  hasChildren?: boolean;
  isCollapsed?: boolean;
  onToggleCollapse?: (id: string) => void;
  onStartEdit?: (id: string) => void;
  backlinks?: ReadonlyArray<{ id: string; snippet: string }>;
  defaultBacklinksOpen?: boolean;
  /** Finished pomodoro sessions logged under this task. */
  pomodoroSessions?: number;
}

export const NoteCard = React.memo(function NoteCard({
  note,
  virtualItem,
  virtualizer,
  indent,
  isReplying,
  editingNoteId,
  draggedId,
  dragOverInfo,
  onNoteClick,
  openContextMenu,
  openContextMenuAt,
  onStartReply,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
  onCancelEdit,
  onSubmitEdit,
  onCancelReply,
  onSubmitReply,
  onExpandNote,
  encrypt,
  decrypt,
  db,
  onTouchDragStart,
  collapsedChildCount = 0,
  hasChildren = false,
  isCollapsed = false,
  onToggleCollapse,
  onStartEdit,
  backlinks = EMPTY_BACKLINKS,
  defaultBacklinksOpen = false,
  pomodoroSessions = 0,
}: NoteCardProps) {
  const { decryptForFeed, nostrPubKey } = useCrypto();
  // note.properties is already decrypted by useNotes → getOrDecrypt
  const props = React.useMemo(() => {
    try { return JSON.parse(note.properties || '{}'); }
    catch { return {}; }
  }, [note.properties]);

  const [status, setStatus]     = useState<string>(normalizeStatus(props));
  const [type, setType]         = useState<string>(props.type || 'sheaf');
  const [targetDate, setDate]   = useState<string>(props.date || '');
  const [completedAt, setCompletedAt] = useState<string>(props.completed_at || '');
  const [recurrence, setRecurrence] = useState<string>(props.recurrence || '');
  const [skill, setSkill] = useState<NoteSkill | undefined>(props.skill);
  const [estimate, setEstimate] = useState<number | null>(parseEstimate(props.estimate));
  const [rpgEnabled] = useRpgMode();
  const [backlinksOpen, setBacklinksOpen] = useState(defaultBacklinksOpen);
  // If the open-by-default flag flips (we move in/out of expand mode), reflect it.
  React.useEffect(() => { setBacklinksOpen(defaultBacklinksOpen); }, [defaultBacklinksOpen]);

  // Synchronize state when underlying note properties change
  React.useEffect(() => {
    setStatus(normalizeStatus(props));
    setType(props.type || 'sheaf');
    setDate(props.date || '');
    setCompletedAt(props.completed_at || '');
    setRecurrence(props.recurrence || '');
    setSkill(props.skill);
    setEstimate(parseEstimate(props.estimate));
  }, [props]);

  // Save a single prop change to DB immediately
  const saveProp = useCallback(async (key: string, val: any) => {
    let current: any = { ...props, status, type, date: targetDate, recurrence, skill, estimate, [key]: val };
    delete current.kind; // remove legacy kind field
    if (key === 'skill' && val === undefined) delete current.skill;
    if (current.estimate == null) delete current.estimate;
    if (key === 'status') {
      const { props: nextProps, freshlyDone } = applyStatusTransition(current, val, status, nostrPubKey);
      current = nextProps;
      if (freshlyDone) {
        playDoneSound();
        bumpDoneCount();
      }
    }
    await db.exec(
      `UPDATE notes SET properties = ?, updated_at = ? WHERE id = ?`,
      [encrypt(JSON.stringify(current)), Date.now(), note.id]
    );

    // Recurring task: deep-clone the entire subtree as the next instance.
    // recurrence === ''  → no recurrence
    // recurrence === '0' → immediate (next root has no date — lands in backlog)
    // recurrence === 'N' → next root scheduled N days from today
    const rootProps = key === 'status' && val === 'done' ? nextRecurrenceProps(current) : null;
    if (rootProps) {
      const now = Date.now();
      const newRootId = newNoteId();

      await db.exec(
        `INSERT INTO notes (id, parent_id, author_id, content, sort_key, properties, feed_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
        [newRootId, null, note.author_id, encrypt(note.content), now.toString(), encrypt(JSON.stringify(rootProps)), note.feed_id, now, now]
      );

      // Pull all descendants of the original note. Columns are encrypted —
      // decrypt with the appropriate key per row before re-encrypting.
      const descendants = await db.execO(
        `WITH RECURSIVE tree AS (
           SELECT * FROM notes WHERE parent_id = ? AND is_deleted = 0
           UNION ALL
           SELECT n.* FROM notes n JOIN tree t ON n.parent_id = t.id WHERE n.is_deleted = 0
         ) SELECT * FROM tree`,
        [note.id]
      ) as any[];

      if (descendants.length > 0) {
        const idMap = new Map<string, string>();
        idMap.set(note.id, newRootId);
        for (const d of descendants) {
          idMap.set(d.id, newNoteId());
        }

        for (const d of descendants) {
          const dec = d.feed_id ? (s: string) => decryptForFeed(s, d.feed_id) : decrypt;
          let plainContent: string;
          let dProps: any;
          try {
            plainContent = dec(d.content);
            dProps = JSON.parse(dec(d.properties));
          } catch {
            // Skip un-decryptable descendant — its own subtree is lost too,
            // since further children reference an id we won't insert.
            continue;
          }
          // A session log belongs to the run it happened in. Cloned, its 'done'
          // would reset to 'todo' below and it would turn up as a task — and the
          // next instance would start with sessions it never had.
          if (dProps.pomodoro === true) continue;

          // Reset per-iteration state: done → todo, no inherited date,
          // children don't carry their own recurrence (only the root spawns).
          const newProps: any = { ...dProps };
          if (newProps.status === 'done') newProps.status = 'todo';
          delete newProps.date;
          delete newProps.completed_at;
          delete newProps.recurrence;

          const newId = idMap.get(d.id)!;
          const newParentId = idMap.get(d.parent_id) || null;

          await db.exec(
            `INSERT INTO notes (id, parent_id, author_id, content, sort_key, properties, feed_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
            [newId, newParentId, d.author_id, encrypt(plainContent), d.sort_key, encrypt(JSON.stringify(newProps)), d.feed_id, now, now]
          );
        }
      }
    }
  }, [db, encrypt, decrypt, decryptForFeed, note, props, status, type, targetDate, recurrence, skill, estimate]);

  const cardInnerRef = useRef<HTMLDivElement>(null);

  // A шиф created a moment ago settles in. takeFresh answers true once per id,
  // so recycled/remounted cards don't replay it on scroll.
  // No effect cleanup on purpose: StrictMode runs this twice, and a cleanup that
  // cancelled the timer left the class stuck — its `both` fill then pinned
  // transform:none and killed the card's hover lift. Removing a class from a
  // node that's gone is harmless.
  React.useLayoutEffect(() => {
    const el = cardInnerRef.current;
    if (!el || !takeFresh(note.id)) return;
    el.classList.add('sn-enter');
    const clear = () => el.classList.remove('sn-enter');
    el.addEventListener('animationend', clear, { once: true });
    setTimeout(clear, 600);
  }, [note.id]);

  const handleStatus = (v: string) => {
    if (v === 'done' && status !== 'done') {
      // Same sum useSkillStats will count: base XP plus the streak bonus frozen now.
      const xp = rpgEnabled && skill && typeof skill.xp === 'number'
        ? Math.floor(Math.max(0, Math.floor(skill.xp)) * (1 + getStreakMultiplier() / 100))
        : undefined;
      celebrateDone(cardInnerRef.current, xp);
    }
    setStatus(v);
    if (v === 'note') {
      setSkill(undefined);
      setDate('');
      setRecurrence('');
      setCompletedAt('');
      setEstimate(null);
    }
    saveProp('status', v);
  };
  const handleDate       = (v: string) => { setDate(v);   saveProp('date', v); };
  const handleRecurrence = (v: string) => { setRecurrence(v); saveProp('recurrence', v); };
  const handleSkill      = (v: NoteSkill | undefined) => { setSkill(v); saveProp('skill', v); };
  const handleEstimate   = (v: number | null) => { if (v === estimate) return; setEstimate(v); saveProp('estimate', v); };

  // ── Touch gestures: swipe-left=reply, swipe-right=cycle status, long-press=context ──
  const touchStartX = useRef(0);
  const touchStartY = useRef(0);
  // Swipe offset is deliberately NOT React state. Storing it in state meant a
  // full NoteCard re-render — TiptapRender, chips, backlinks and all — on every
  // touchmove, i.e. once per frame for the whole gesture, which is what made
  // swiping feel sticky on phones. The gesture now writes transform/opacity
  // straight to the DOM and React never re-renders while a finger is down.
  const swipeOffsetRef = useRef(0);
  const swipeRafRef = useRef<number | null>(null);
  const replyHintRef = useRef<HTMLDivElement>(null);
  const editHintRef = useRef<HTMLDivElement>(null);
  const editLabelRef = useRef<HTMLSpanElement>(null);
  const isSwiping = useRef(false);
  // The axis is decided once per gesture and never revisited — see onMove.
  const axisLocked = useRef(false);
  const longPressTimer = useRef<ReturnType<typeof setTimeout>>();
  const willChangeTimer = useRef<ReturnType<typeof setTimeout>>();
  // True when a touch began on a link/hashtag — suppresses swipe + long-press so
  // the native <a>/onClick tap survives (mobile: links in read view were dead).
  const touchOnLink = useRef(false);
  // Removes the window-level touchmove/end/cancel listeners of the gesture in
  // flight. Null when no finger is down.
  const gestureCleanup = useRef<(() => void) | null>(null);

  // Swipe-right opens the editor. It replaced a status cycle, which needed up
  // to three swipes to reach 'done' and meant nothing at all on a plain note.
  const canSwipeEdit = !!onStartEdit && editingNoteId !== note.id;

  // Paint the current swipe position. Called from a rAF so a burst of
  // touchmoves collapses into one write per frame.
  const paintSwipe = useCallback((offset: number) => {
    const card = cardInnerRef.current;
    if (card) {
      // Resting state keeps the CSS transition so the card eases home; while
      // the finger drives it, the transition has to be off or it lags behind.
      card.style.transition = offset !== 0 ? 'none' : CARD_TRANSITION;
      card.style.transform = offset !== 0 ? `translateX(${offset}px)` : '';
    }
    replyHintRef.current?.classList.toggle('visible', offset < -20);
    const edit = editHintRef.current;
    if (edit) edit.style.opacity = offset > 0 ? String(Math.min(0.9, (offset - 5) / 55)) : '0';
    const label = editLabelRef.current;
    if (label) label.style.opacity = offset > 24 ? '1' : '0';
  }, []);

  const scheduleSwipePaint = useCallback((offset: number) => {
    swipeOffsetRef.current = offset;
    if (swipeRafRef.current !== null) return;
    swipeRafRef.current = requestAnimationFrame(() => {
      swipeRafRef.current = null;
      paintSwipe(swipeOffsetRef.current);
    });
  }, [paintSwipe]);

  /** Snap back to rest immediately, dropping any frame still queued. */
  const resetSwipe = useCallback(() => {
    if (swipeRafRef.current !== null) {
      cancelAnimationFrame(swipeRafRef.current);
      swipeRafRef.current = null;
    }
    swipeOffsetRef.current = 0;
    paintSwipe(0);
    // Hold the compositor layer until the card has finished easing home —
    // de-promoting mid-animation costs a repaint at exactly the wrong moment.
    clearTimeout(willChangeTimer.current);
    willChangeTimer.current = setTimeout(() => {
      if (cardInnerRef.current) cardInnerRef.current.style.willChange = '';
    }, 250);
  }, [paintSwipe]);

  // Tear down everything the gesture in flight owns: the window-level
  // listeners AND the pending long-press. The timer has to go with them — it
  // closes over the note.id it was armed for, so a row the virtualizer remaps
  // inside the 500ms press would otherwise open a context menu (Delete/Pin)
  // for a note that is no longer under the finger.
  const detachGesture = useCallback(() => {
    clearTimeout(longPressTimer.current);
    axisLocked.current = false;
    gestureCleanup.current?.();
    gestureCleanup.current = null;
  }, []);

  // Cleanup long-press timer, queued frame and gesture listeners on unmount
  React.useEffect(() => {
    return () => {
      clearTimeout(longPressTimer.current);
      clearTimeout(willChangeTimer.current);
      if (swipeRafRef.current !== null) cancelAnimationFrame(swipeRafRef.current);
      gestureCleanup.current?.();
      gestureCleanup.current = null;
    };
  }, []);

  // The virtualizer recycles a card's DOM node onto a different note. If that
  // happens mid-gesture the node keeps the inline transform of the swipe it was
  // never told had ended, which is the "card stays frozen half-swiped" bug.
  React.useEffect(() => {
    detachGesture();
    isSwiping.current = false;
    swipeOffsetRef.current = 0;
    paintSwipe(0);
  }, [note.id, detachGesture, paintSwipe]);

  const finishSwipe = useCallback((commit: boolean) => {
    detachGesture();
    clearTimeout(longPressTimer.current);
    if (commit && isSwiping.current) {
      const offset = swipeOffsetRef.current;
      if (offset < -48) {
        onStartReply?.(note.id);
      } else if (offset > 48 && canSwipeEdit) {
        if (navigator.vibrate) navigator.vibrate(30);
        onStartEdit!(note.id);
      }
    }
    isSwiping.current = false;
    resetSwipe();
  }, [detachGesture, resetSwipe, onStartReply, onStartEdit, canSwipeEdit, note.id]);

  const handleTouchStart = (e: React.TouchEvent) => {
    // The branch toggle is a tap target, not a swipe surface — starting a
    // long-press or a swipe from it would fight the tap it exists for.
    touchOnLink.current = !!(e.target as Element).closest?.('a, .hashtag-decorator, .task-checkbox, .branch-toggle');
    if (touchOnLink.current) return;
    // A second finger landing mid-gesture must not stack listeners/timers.
    detachGesture();
    // changedTouches[0], not touches[0]: the finger that fired *this* event.
    // With a finger already down elsewhere, touches[0] is that older one.
    const start = e.changedTouches[0];
    const touchId = start.identifier;
    touchStartX.current = start.clientX;
    touchStartY.current = start.clientY;
    isSwiping.current = false;
    // Promote to its own layer now, while there's still a frame of slack before
    // the finger moves — asking for it mid-gesture is too late to help.
    clearTimeout(willChangeTimer.current);
    if (cardInnerRef.current) cardInnerRef.current.style.willChange = 'transform';
    const lpX = start.clientX;
    const lpY = start.clientY;
    longPressTimer.current = setTimeout(() => {
      openContextMenuAt?.(lpX, lpY, note.id);
    }, 500);

    /** The finger that owns this gesture, if it is among `list`. */
    const ownTouch = (list: TouchList) => {
      for (let i = 0; i < list.length; i++) {
        if (list[i].identifier === touchId) return list[i];
      }
      return null;
    };

    // Move/end are tracked on window, not through React. A synthetic touchend
    // only arrives if the original node is still mounted and still owned by
    // this note; a window listener hears our finger lift wherever it happens,
    // so the card can never be left stranded mid-swipe.
    const onMove = (ev: TouchEvent) => {
      const t = ownTouch(ev.changedTouches);
      if (!t) return;
      const dx = t.clientX - touchStartX.current;
      const dy = t.clientY - touchStartY.current;
      if (Math.abs(dx) > 8 || Math.abs(dy) > 8) clearTimeout(longPressTimer.current);
      // Vertical wins once and for all: the axis is settled on the first
      // movement past the threshold and never revisited, so a gesture that
      // started as a scroll stays a scroll however far it later drifts
      // sideways. The feed is the scroll surface — a diagonal flick belongs to
      // it, not to us.
      if (!axisLocked.current && Math.max(Math.abs(dx), Math.abs(dy)) > 5) {
        axisLocked.current = true;
        isSwiping.current = Math.abs(dx) > Math.abs(dy);
      }
      if (!isSwiping.current) return;
      // touch-action: pan-y already tells the browser this is ours, but a
      // gesture that began before that took effect can still be treated as a
      // scroll and cancelled out from under us.
      if (ev.cancelable) ev.preventDefault();
      // Travel cap, not the commit threshold (48). It has to be wider than
      // the hint labels or the card clips "Ответить" / "Изменить" in half.
      if (dx < 0) scheduleSwipePaint(Math.max(-SWIPE_MAX, dx));
      else if (canSwipeEdit) scheduleSwipePaint(Math.min(SWIPE_MAX, dx));
      else scheduleSwipePaint(0);
    };
    // Only our own finger leaving ends the gesture: another card's touchend
    // used to commit this card's swipe too.
    const onEnd = (ev: TouchEvent) => { if (ownTouch(ev.changedTouches)) finishSwipe(true); };
    const onCancel = (ev: TouchEvent) => { if (ownTouch(ev.changedTouches)) finishSwipe(false); };
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onEnd);
    window.addEventListener('touchcancel', onCancel);
    gestureCleanup.current = () => {
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onEnd);
      window.removeEventListener('touchcancel', onCancel);
    };
  };

  const isDragOverChild   = dragOverInfo?.id === note.id && dragOverInfo?.zone === 'child';
  const isDragOverSibling = dragOverInfo?.id === note.id && dragOverInfo?.zone === 'sibling';

  let baseBg = 'transparent';
  if (status === 'done')      baseBg = 'rgba(34, 197, 94, 0.06)';
  else if (status === 'todo') baseBg = 'rgba(239, 68, 68, 0.06)';
  else if (status === 'doing') baseBg = 'rgba(96, 149, 237, 0.09)';
  else if (status === 'archived') baseBg = 'var(--bg-hover)';

  const finalBg = isReplying ? 'var(--accent-bg)' : baseBg;

  // Task chips (date, skill, recurrence) are hidden when status is 'note'
  const showTaskChips = status !== 'note';

  // Pomodoro session note: compact read-only log entry, not a real task card.
  // The text content already encodes "🍅 Nмин · skill"; no chips/editor needed.
  if (props.pomodoro === true) {
    const time = formatNoteDate(note.created_at);
    let plainText = '';
    try {
      const doc = JSON.parse(note.content);
      const getText = (n: any): string => n.type === 'text' ? (n.text || '') : (n.content || []).map(getText).join('');
      plainText = getText(doc);
    } catch { plainText = ''; }

    // Strip leading 🍅 emoji stored in content — replaced by icon in render
    const displayText = plainText.replace(/^🍅\s*/, '');

    return (
      <div
        key={virtualItem.key}
        data-index={virtualItem.index}
        data-note-id={note.id}
        ref={virtualizer.measureElement}
        className="note-card pomodoro-log"
        onContextMenu={(e) => openContextMenu(e, note.id)}
        style={{
          position: 'absolute', top: 0, left: 0, width: '100%',
          transform: `translateY(${virtualItem.start}px)`,
          // `indent` is already in pixels (depth * 24); multiplying it again
          // was a leftover from when this prop carried a depth level, and put a
          // nested pomodoro row 390px in — off-screen entirely on a phone.
          padding: `2px 6px 2px ${6 + indent}px`,
          opacity: draggedId === note.id ? 0.3 : 0.7,
        }}
      >
        <div style={{
          display: 'flex', alignItems: 'center', gap: '8px',
          padding: '4px 12px',
          fontSize: '0.78rem',
          color: 'var(--text-faint)',
          fontFamily: 'var(--font-mono)',
          background: 'transparent',
          borderLeft: '2px solid var(--line)',
        }}>
          <span style={{ display: 'flex', flexShrink: 0, color: 'var(--sn-orange, #f97316)' }}>
            <IconTimer size={13} />
          </span>
          <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {displayText}
          </span>
          <span style={{ fontSize: '0.7rem', color: 'var(--text-faint)' }}>{time}</span>
        </div>
      </div>
    );
  }

  return (
    <div
      key={virtualItem.key}
      data-index={virtualItem.index}
      data-note-id={note.id}
      ref={virtualizer.measureElement}
      onDragOver={(e) => onDragOver(e, note.id)}
      onDragLeave={onDragLeave}
      onDrop={(e) => onDrop(e, note.id)}
      onDragEnd={onDragEnd}
      className="note-card"
      style={{
        position: 'absolute', top: 0, left: 0, width: '100%',
        transform: `translateY(${virtualItem.start}px)`,
        padding: '2px 6px',
        opacity: draggedId === note.id ? 0.3 : 1,
      }}
    >
      {/* Depth marker — vertical line by default, overridden per theme */}
      {note.depth > 0 && (
        <div
          className="note-depth-marker"
          style={{ left: `calc(6px + ${indent - 10}px)` }}
        />
      )}

      {/* ── Card panel with swipe wrapper ── */}
      <div style={{ marginLeft: `${indent}px`, position: 'relative' }}>
        {/* Swipe hints. Both are driven by paintSwipe writing straight to these
            nodes — no swipe value reaches React, so the card never re-renders
            mid-gesture. They render at rest state and stay mounted. */}
        <div ref={replyHintRef} className="swipe-reply-hint">
          ↩ Ответить
        </div>
        {/* Edit hint — background layer revealed by right swipe */}
        <div ref={editHintRef} style={{
          position: 'absolute', inset: 0,
          borderRadius: 'var(--radius-lg)',
          background: 'var(--accent-bg)',
          opacity: 0,
          transition: 'opacity 0.2s',
          pointerEvents: 'none',
          display: 'flex', alignItems: 'center', paddingLeft: '14px', gap: '6px',
        }}>
          <span ref={editLabelRef} style={{
            display: 'flex', alignItems: 'center', gap: '5px',
            fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.03em',
            color: 'var(--text)',
            opacity: 0,
            transition: 'opacity 0.1s',
          }}>
            <IconEdit size={12} /> Изменить
          </span>
        </div>

      <div
        ref={cardInnerRef}
        className="note-card-swipeable note-card-inner"
        data-status={status}
        onTouchStart={handleTouchStart}
        style={{
          background: finalBg !== 'transparent' ? finalBg : 'var(--card-bg)',
          border: (isDragOverSibling || isDragOverChild)
            ? '1px solid var(--accent)'
            : '1px solid var(--line)',
          borderRadius: 'var(--radius-lg)',
          padding: '12px 40px 8px 16px',
          position: 'relative',
          overflow: editingNoteId === note.id ? 'visible' : 'hidden',
          transition: CARD_TRANSITION,
        }}>

        {/* Drag handle — top-right corner, same element for desktop drag
            and mobile touch-drag. Hidden while the card is being edited. */}
        {editingNoteId !== note.id && (
          <div
            className="drag-handle"
            draggable
            onDragStart={(e) => onDragStart(e, note.id)}
            onTouchStart={onTouchDragStart ? (e) => {
              // Stops the card's touchstart: the drag handle owns this gesture,
              // so no swipe listeners are attached for it in the first place.
              e.stopPropagation();
              onTouchDragStart(note.id, e.changedTouches[0]);
            } : undefined}
            style={{
              opacity: draggedId === note.id ? 1 : undefined,
              color: draggedId === note.id ? 'var(--accent)' : undefined,
            }}
            aria-label="Перетащить"
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor">
              <circle cx="4" cy="3" r="1.2"/><circle cx="10" cy="3" r="1.2"/>
              <circle cx="4" cy="7" r="1.2"/><circle cx="10" cy="7" r="1.2"/>
              <circle cx="4" cy="11" r="1.2"/><circle cx="10" cy="11" r="1.2"/>
            </svg>
          </div>
        )}

        {/* DnD indicators */}
        {draggedId && draggedId !== note.id && (isDragOverSibling || isDragOverChild) && (
          <div style={{
            position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 10,
            borderRadius: 'inherit',
            border: isDragOverChild ? '2px solid var(--accent)' : 'none',
            background: isDragOverChild ? 'rgba(55, 53, 47, 0.03)' : 'transparent'
          }}>
            {isDragOverSibling && (
              <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '4px', background: 'var(--accent)', borderRadius: '4px 0 0 4px' }} />
            )}
          </div>
        )}

        {/* ── Card body ── */}
        <div style={{ position: 'relative', zIndex: 2 }} onContextMenu={(e) => openContextMenu(e, note.id)}>


          {/* CONTENT */}
          {editingNoteId === note.id ? (
            <div onClick={(e: any) => e.stopPropagation()}>
              <TweetEditor
                initialAst={note.content} initialPropsStr={note.properties}
                draftKey={editDraftKeyFor(note.id)} draftBase={note.updated_at}
                feedId={note.feed_id}
                placeholder="Редактировать..." buttonText="Сохранить"
                onCancel={() => onCancelEdit && onCancelEdit()}
                onSubmit={(ast, propsJson) => { if (onSubmitEdit) onSubmitEdit(note.id, ast, propsJson); }}
                onExpand={() => onExpandNote?.(note.id)}
                autoFocus
              />
            </div>
          ) : (
            <>
              <div className="note-content">
                <TiptapRender
                  astString={note.content}
                  onUpdateAST={(newAst) => db.exec(`UPDATE notes SET content = ?, updated_at = ? WHERE id = ?`, [encrypt(newAst), Date.now(), note.id])}
                />
              </div>

              {/* Branch toggle. Shown whenever the note has children — not just
                  while collapsed — so there's a visible way to fold a branch
                  without hunting through the long-press menu. The child count
                  only earns its place when the children are hidden. */}
              {hasChildren && (
                <button
                  type="button"
                  className="branch-toggle"
                  aria-expanded={!isCollapsed}
                  aria-label={isCollapsed ? 'Развернуть ветку' : 'Свернуть ветку'}
                  title={isCollapsed ? 'Развернуть ветку' : 'Свернуть ветку'}
                  onClick={e => { e.stopPropagation(); onToggleCollapse?.(note.id); }}
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: '4px',
                    marginTop: '6px', padding: '2px 8px',
                    fontSize: '0.72rem', fontFamily: 'var(--font-mono)',
                    color: isCollapsed ? 'var(--text-sub)' : 'var(--text-faint)',
                    background: isCollapsed ? 'var(--bg-hover)' : 'transparent',
                    border: '1px solid var(--line)',
                    borderRadius: 'var(--radius)',
                    cursor: 'pointer', userSelect: 'none',
                  }}
                >
                  {/* One chevron that turns, rather than two icons swapping. */}
                  <span className="branch-toggle-chevron" data-collapsed={isCollapsed ? '1' : '0'} style={{ display: 'inline-flex' }}>
                    <IconChevronRight size={11} />
                  </span>
                  {isCollapsed && collapsedChildCount > 0 && <span>{collapsedChildCount}</span>}
                </button>
              )}

              {/* ── Footer: props + timestamp + pin ── */}
              <div
                style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginTop: '10px' }}
                onClick={e => e.stopPropagation()}
                onMouseDown={e => e.stopPropagation()}
                onDragStart={e => e.stopPropagation()}
                onTouchStart={e => e.stopPropagation()}
                onTouchEnd={e => e.stopPropagation()}
              >
                <PropChip value={status} options={STATUSES} onChange={handleStatus} />
                {showTaskChips && recurrence !== '' && !Number.isNaN(parseInt(recurrence)) && (
                  <RecurrenceChip value={recurrence} onChange={handleRecurrence} />
                )}
                {showTaskChips && targetDate && (
                  <DatePicker value={targetDate} onChange={handleDate} />
                )}
                {showTaskChips && (estimate || pomodoroSessions > 0) && (
                  <EstimateChip estimate={estimate} sessions={pomodoroSessions} onChange={handleEstimate} />
                )}
                {showTaskChips && status === 'done' && completedAt && (
                  <CompletionDateChip value={completedAt} />
                )}
                {showTaskChips && skill && rpgEnabled && (
                  <SkillChip value={skill} onChange={handleSkill} existingNames={getAllSkillNames()} />
                )}
                <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  {backlinks.length > 0 && (
                    <button
                      type="button"
                      className="sn-chip"
                      data-chip-kind="backlinks"
                      data-chip-active={backlinksOpen ? '1' : '0'}
                      onClick={e => { e.stopPropagation(); setBacklinksOpen(o => !o); }}
                      title={backlinksOpen ? 'Скрыть упоминания' : `Упомянуто в ${backlinks.length}`}
                      style={{
                        ...CHIP_BASE,
                        ...(backlinksOpen ? {
                          color: '#93c5fd',
                          background: 'rgba(147, 197, 253, 0.10)',
                          borderColor: 'rgba(147, 197, 253, 0.30)',
                        } : {}),
                      }}
                    >
                      <IconReply size={11} />
                      <span>{backlinks.length}</span>
                    </button>
                  )}
                  {!!note.is_pinned && (
                    <span style={{ color: 'var(--text-faint)', opacity: 0.6, display: 'flex' }}><IconPin size={11} /></span>
                  )}
                  {onStartReply && (
                    <button
                      type="button"
                      className="note-reply-chip-inline"
                      title="Ответить"
                      aria-label="Ответить"
                      onClick={(e) => { e.stopPropagation(); onStartReply(note.id); }}
                    >
                      <IconReply size={12} />
                    </button>
                  )}
                  <span style={{ fontSize: '0.68rem', color: 'var(--text-faint)', fontFamily: 'var(--font-mono)' }}>
                    {formatNoteDate(note.created_at)}
                  </span>
                </div>
              </div>

              {/* Linked references — sits at the bottom of this card, above
                  any child threads which render as sibling cards below. */}
              {backlinks.length > 0 && backlinksOpen && (
                <div
                  onClick={e => e.stopPropagation()}
                  style={{
                    marginTop: '10px', paddingTop: '8px',
                    borderTop: '1px dashed var(--line)',
                    display: 'flex', flexDirection: 'column', gap: '4px',
                  }}
                >
                  <div style={{ fontSize: '0.66rem', color: 'var(--text-faint)', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: '2px' }}>
                    Упомянуто в {backlinks.length}
                  </div>
                  {backlinks.map(b => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onNoteClick?.(b.id); }}
                      style={{
                        display: 'flex', alignItems: 'center', gap: '6px',
                        textAlign: 'left',
                        background: 'transparent',
                        border: '1px solid var(--line)',
                        borderRadius: '4px',
                        padding: '4px 8px',
                        color: 'var(--text-sub)',
                        fontSize: '0.78rem',
                        fontFamily: 'var(--font-body)',
                        cursor: 'pointer',
                        overflow: 'hidden',
                        whiteSpace: 'nowrap',
                        textOverflow: 'ellipsis',
                        transition: 'background 0.1s, border-color 0.1s, color 0.1s',
                      }}
                      onMouseEnter={e => {
                        e.currentTarget.style.background = 'var(--bg-hover)';
                        e.currentTarget.style.color = 'var(--text)';
                      }}
                      onMouseLeave={e => {
                        e.currentTarget.style.background = 'transparent';
                        e.currentTarget.style.color = 'var(--text-sub)';
                      }}
                    >
                      <IconReply size={11} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {b.snippet || '(без текста)'}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        {/* Reply form */}
        {isReplying && (
          <div style={{ marginTop: '0.75rem' }}>
            <TweetEditor
              placeholder="Напиши ответ..." buttonText="Отправить"
              feedId={note.feed_id}
              initialPropsStr={JSON.stringify({ status: childNoteStatus({ status }) })}
              onCancel={() => onCancelReply && onCancelReply()}
              onSubmit={(ast, propsJson) => { if (onSubmitReply) onSubmitReply(note.id, ast, propsJson); }}
              onExpand={() => onExpandNote?.(note.id)}
              autoFocus
            />
          </div>
        )}
      </div>
      </div>{/* end swipe wrapper */}

    </div>
  );
}, (prev, next) => {
  // Custom comparator. Function props are intentionally excluded — they
  // are stabilized with useCallback in Feed.tsx.
  //
  // editingNoteId/draggedId/dragOverInfo are scoped to "did this card's
  // own state change?" so dragging or editing one card doesn't re-render
  // every other card in a 3000-note feed.
  const id = next.note.id;
  const prevHover = prev.dragOverInfo && prev.dragOverInfo.id === id ? prev.dragOverInfo.zone : null;
  const nextHover = next.dragOverInfo && next.dragOverInfo.id === id ? next.dragOverInfo.zone : null;
  return (
    prev.note.id === id &&
    prev.note.updated_at === next.note.updated_at &&
    prev.note.properties === next.note.properties &&
    prev.note.content === next.note.content &&
    prev.note.is_pinned === next.note.is_pinned &&
    prev.note.parent_id === next.note.parent_id &&
    prev.note.sort_key === next.note.sort_key &&
    prev.indent === next.indent &&
    prev.isReplying === next.isReplying &&
    (prev.editingNoteId === id) === (next.editingNoteId === id) &&
    (prev.draggedId === id) === (next.draggedId === id) &&
    prevHover === nextHover &&
    prev.virtualItem.index === next.virtualItem.index &&
    prev.virtualItem.start === next.virtualItem.start &&
    prev.collapsedChildCount === next.collapsedChildCount &&
    prev.hasChildren === next.hasChildren &&
    prev.isCollapsed === next.isCollapsed &&
    prev.backlinks === next.backlinks &&
    prev.defaultBacklinksOpen === next.defaultBacklinksOpen
  );
});
