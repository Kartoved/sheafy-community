import { installStressTools } from './dev/stressTools';
import React, { useState, useRef, useEffect, useCallback, lazy, Suspense } from 'react';
import { useDB } from './db/DBContext';
import { Feed, extractTags, extractPlainText } from './components/Feed';
import { TweetEditor } from './components/TiptapEditor';
import { useNotes, useFeeds, useFeedRole, rescueOrphans } from './db/hooks';
import { useCrypto } from './crypto/CryptoContext';
import { decodeInviteLink, hashHasInvite } from './sharing/inviteLink';
import { SyncEvents, whenFirstBackfill, syncHasDelivered } from './sync/events';
import { APP_VERSION } from './data/changelog';
import { IS_TEST_BUILD } from './buildInfo';
import type { Feed as FeedData, Note } from './db/hooks';

const EMPTY_FEEDS: FeedData[] = [];
const EMPTY_NOTES: Note[] = [];

// Heavy / rarely-shown UI — kept out of the initial bundle.
const SettingsModal = lazy(() => import('./components/SettingsModal'));
const NoteGraph = import.meta.env.VITE_SHEAFY_TEST === '1' ? lazy(() => import('./graph/NoteGraph')) : null;
const WhatsNewModal = lazy(() => import('./components/WhatsNewModal'));
const Lightbox = lazy(() => import('./editor/components/Lightbox').then(m => ({ default: m.Lightbox })));
import { useAppearance, FONT_FAMILIES } from './hooks/useAppearance';
import { useMobileNav, type MobileTab } from './hooks/useMobileNav';
import { useNoteWriters } from './hooks/useNoteWriters';
import { useOneTimeMigrations } from './hooks/useOneTimeMigrations';
import { useSyncEngine } from './hooks/useSyncEngine';
import { FeedsSidebar, parseLucideAvatar } from './layout/FeedsSidebar';
import { MobileFeedsSheet } from './layout/MobileFeedsSheet';
import { RightSidebar } from './layout/RightSidebar';
import { DashboardPanel } from './layout/DashboardPanel';
import { OverviewScreen } from './layout/OverviewScreen';
import { useInbox } from './db/useInbox';
import { planFor } from './utils/pomodoroEstimate';
import { usePomodoro } from './hooks/usePomodoro';
import { useStreak } from './hooks/useStreak';
import { useRpgMode } from './hooks/useRpgMode';
import { useFeedActions } from './hooks/useFeedActions';
import { useBackupActions } from './hooks/useBackupActions';
import { useExportImport } from './hooks/useExportImport';
import { setStreakMultiplier, getStreakMultiplier } from './utils/streakBridge';
import { initBgImage } from './utils/bgImage';
import { requestPersistentStorage } from './utils/persistStorage';
import { useSkillStats } from './db/useSkillStats';
import { useHotkeyDispatcher, useCommand } from './hotkeys/runtime';
import { ToastContainer, showToast } from './components/Toast';
import { SearchBar } from './components/SearchBar';
import { IconSettings, IconX, IconArrowLeft, IconChat } from './components/icons';
import { UpdatePrompt } from './components/UpdatePrompt';
import { RpgBanner } from './components/RpgBanner';
import { draftKeyFor, editDraftKeyFor } from './utils/draftKey';
import { SHARING_ENABLED, AI_CHAT_ENABLED } from './featureFlags';
import { AiChatPanel } from './ai/AiChatPanel';
import type { SectionId } from './components/SettingsModal';
import './index.css';
import './helm-lab.css'; // experimental Helm copy ([data-theme="helm-lab"])
import { newNoteId } from './utils/ids';
import { defaultNotePropsJson, childNoteStatus } from './utils/defaultNoteStatus';

// ─── Helpers ──────────────────────────────────────────────────────────
const uid = newNoteId;

// Re-renders on breakpoint change so orientation/resize doesn't leave the
// mobile tab UI desynced.
function useIsMobile() {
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
  return isMobile;
}



// ─── App ──────────────────────────────────────────────────────────────
/**
 * A composer opened as a full-screen overlay. On mobile this is the ONLY
 * composer — the inline one is hidden by `.mobile-editor-hide` — so it has to
 * carry a `draftKey` of its own, or autosave is dead on phones.
 */
interface FullscreenDraft {
  ast: string;
  propsJson: string;
  onSubmit: (ast: string, pj: string) => void;
  /**
   * localStorage slot for the unsent draft. Omitted when editing an existing
   * note: TweetEditor seeds from `initialAst` in preference to a stored draft,
   * so a key there would only accumulate content nothing ever reads back.
   */
  draftKey?: string;
  /** `updated_at` of the note being edited — see TweetEditor's draftBase. */
  draftBase?: number;
}

function App() {
  const db = useDB();
  const crypto = useCrypto();
  const { encrypt, decrypt, encryptForFeed, decryptForFeed, nostrPubKey, deriveNewFeedKey, encryptFeedKey, nickname, setNickname } = crypto;
  const useCryptoRef = useRef(crypto);
  useCryptoRef.current = crypto;
  const [showSettings, setShowSettings] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SectionId | undefined>(undefined);
  // Desktop AI chat drawer. On mobile the chat is the `chat` tab instead.
  const [aiChatOpen, setAiChatOpen] = useState(false);
  const [showWhatsNew, setShowWhatsNew] = useState(false);
  const [lightboxEntry, setLightboxEntry] = useState<{ url: string; name: string } | null>(null);
  // Mobile feed view-options menu (hamburger lives in the header; sheet in Feed).
  const [feedOptionsOpen, setFeedOptionsOpen] = useState(false);
  const [feedOptionsActive, setFeedOptionsActive] = useState(false);

  const isMobile = useIsMobile();
  const isMobileRef = useRef(isMobile);
  isMobileRef.current = isMobile;

  const [rpgEnabled] = useRpgMode();

  // ── Mobile tab navigation ─────────────────────────────────────────
  const touchStartX = useRef(0);
  const touchStartY = useRef(0);
  const {
    mobileTab, mobileTabRef, navigateTab,
    mobileFeedsOpen, setMobileFeedsOpen,
    mobileSearchOpen, setMobileSearchOpen,
  } = useMobileNav({
    isMobileRef,
    rpgEnabled,
    onPopOverlay: () => {
      if (fullscreenDraftRef.current) { setFullscreenDraft(null); return true; }
      return false;
    },
  });
  const closeMobileFeeds = useCallback(() => setMobileFeedsOpen(false), [setMobileFeedsOpen]);

  // ── One-time graph integrity check ────────────────────────────────
  // ~600ms on a large DB and it competes with the feed/dashboard queries on the
  // single SQLite connection, inflating their times too. It's a rare-case safety
  // net (cycle break + cascade cleanup), not needed before first paint — so run
  // it once the main thread goes idle instead of on the critical path.
  const rescueDone = useRef(false);
  useEffect(() => {
    if (rescueDone.current) return;
    rescueDone.current = true;
    const run = () => { rescueOrphans(db); };
    const ric = (window as any).requestIdleCallback;
    if (typeof ric === 'function') ric(run, { timeout: 5000 });
    else setTimeout(run, 2000);
  }, [db]);

  // ── Internal backlink navigation (scrollToNote — basic) ────────────
  useEffect(() => {
    (window as any).scrollToNote = (id: string) => {
      setFocusedTweetId(id);
    };
    return () => { delete (window as any).scrollToNote; };
  }, []);

  // ── Global lightbox (image zoom) ───────────────────────────────────
  useEffect(() => {
    (window as any).openLightbox = (url: string, name: string) => setLightboxEntry({ url, name });
    (window as any).onHashtagClick = (tag: string) => {
      // Apply the filter and let the "Сбросить фильтр" chip be the single exit.
      // Opening the mobile search panel here stacked 3 redundant affordances
      // (search box + tag pill + reset chip) for one filter.
      setSearchQuery(tag);
    };
    return () => { 
      delete (window as any).openLightbox;
      delete (window as any).onHashtagClick;
    };
  }, []);

  useOneTimeMigrations();

  // ── Feeds ──────────────────────────────────────────────────────────
  const loadedFeeds = useFeeds();
  const feeds = loadedFeeds ?? EMPTY_FEEDS;
  const [activeFeedId, setActiveFeedId] = useState<string | null>(null);

  // Auto-create default feed and set active on first load
  useEffect(() => {
    if (feeds.length > 0 && !activeFeedId) {
      setActiveFeedId(feeds[0].id);
    }
  }, [feeds, activeFeedId]);

  useEffect(() => {
    if (import.meta.env.DEV && activeFeedId) {
      return installStressTools(db, activeFeedId, encryptForFeed, nostrPubKey);
    }
  }, [db, activeFeedId, encryptForFeed, nostrPubKey]);

  // ── Re-register FEKs for all feeds whenever feeds list changes ────
  // Use a Set to track which feed IDs have been registered so that:
  // a) We don't skip re-registration after the first load (fixes new-device race
  //    where sync pushes encryption_key after the initial feeds fetch), and
  // b) We don't redundantly re-decrypt keys for already-registered feeds.
  const fekRegisteredIds = useRef(new Set<string>());
  useEffect(() => {
    if (feeds.length === 0) return;
    const { registerFeedKey, decryptFeedKey: dfk } = useCryptoRef.current;
    for (const feed of feeds) {
      if (feed.encryption_key && !fekRegisteredIds.current.has(feed.id)) {
        try {
          const fekHex = dfk(feed.encryption_key);
          registerFeedKey(feed.id, fekHex);
          fekRegisteredIds.current.add(feed.id);
        } catch { /* ignore malformed keys */ }
      }
    }
  }, [feeds]);

  // ── navigateToNote: find or create note in the active feed, focus ──
  useEffect(() => {
    (window as any).navigateToNote = async (noteId: string) => {
      const existing = await db.execO(`SELECT id, feed_id, is_deleted FROM notes WHERE id = ?`, [noteId]) as any[];
      if (existing.length > 0) {
        if (existing[0].is_deleted) {
          showToast('Этот шиф был удалён.', 'info');
          return;
        }
        // Every feed is a separate space: a link never carries the user into
        // another one. Cross-feed links can't be created any more (the `[[`
        // dropdown is feed-scoped); this covers the ones made before that.
        // Feed-less notes still open: card editors used to create `[[` stubs
        // with feed_id NULL, and a link is the only way back to them.
        if (existing[0].feed_id && existing[0].feed_id !== activeFeedId) {
          showToast('Этот шиф в другом потоке.', 'info');
          return;
        }
        setFocusedTweetId(noteId);
        if (window.innerWidth <= 640) navigateTab('feed');
      } else {
        // Note doesn't exist — create it in the active feed
        const now = Date.now();
        const content = JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Новый шиф' }] }] });
        const enc = activeFeedId ? (s: string) => encryptForFeed(s, activeFeedId) : encrypt;
        await db.exec(
          `INSERT INTO notes (id, parent_id, author_id, content, sort_key, properties, feed_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
          [noteId, null, nostrPubKey, enc(content), now.toString(), enc(defaultNotePropsJson()), activeFeedId, now, now]
        );
        setFocusedTweetId(noteId);
      }
    };
    return () => { delete (window as any).navigateToNote; };
  }, [db, encrypt, activeFeedId]);

  useSyncEngine(useCryptoRef);

  // ── iOS virtual keyboard: publish visual-viewport height as --vvh ──
  // Zen editor & modals use `height: var(--vvh, 100dvh)` so the keyboard
  // doesn't overlap the input area. rAF-throttle: iOS fires resize/scroll
  // events at very high frequency while the keyboard animates in/out.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let rafId: number | null = null;
    const update = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        try {
          document.documentElement.style.setProperty('--vvh', `${vv.height}px`);
          document.documentElement.style.setProperty('--vv-offset', `${vv.offsetTop}px`);
        } catch { /* ignore */ }
      });
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, []);

  // Auto-create default feed on very first load (wait for sync to try first)
  const defaultFeedCreated = useRef(false);
  useEffect(() => {
    if (defaultFeedCreated.current) return;
    defaultFeedCreated.current = true;
    (async () => {
      // A new device that already has an account must not invent its own
      // `feed-default`: the id is shared, so the CRDT merges it column by column
      // into the real one — it can stamp a key onto a feed whose notes were
      // written without one, and win the name tie-break. A fixed 4s wait lost
      // that race on any history big enough to replay slower (relays send it
      // newest-first, and the feeds rows are the oldest). Wait for the replay
      // itself; offline there is nothing to wait for, and the cap covers a
      // relay that never answers.
      // A long history pages in for longer than 20s on a slow phone; while the
      // relay keeps delivering, keep waiting rather than invent a feed mid-replay.
      if (navigator.onLine && !(await whenFirstBackfill(20_000)) && syncHasDelivered()) {
        await whenFirstBackfill(180_000);
      }
      const existing = await db.execO(`SELECT id FROM feeds LIMIT 1`);
      if ((existing as any[]).length === 0) {
        const id = 'feed-default';
        const now = Date.now();
        const fekHex = deriveNewFeedKey(0);
        const encryptedFek = encryptFeedKey(fekHex);
        await db.exec(
          `INSERT OR IGNORE INTO feeds (id, name, color, encryption_key, key_index, is_shared, created_at) VALUES (?,?,?,?,?,?,?)`,
          [id, encrypt('Мой поток'), '#787774', encryptedFek, 0, 0, now]
        );
        setActiveFeedId(id);
      }
    })();
  }, [db, encrypt]);

  const {
    createFeed: handleCreateFeed,
    updateFeed: handleUpdateFeed,
    archiveFeed: handleArchiveFeed,
    deleteFeed: handleDeleteFeed,
    shareFeed: handleShareFeed,
    importSharedFeed: handleImportSharedFeed,
  } = useFeedActions({ feeds, activeFeedId, setActiveFeedId });

  // ── Auto-import invite from URL fragment (/invite#i=<b64>) ────────
  // Runs once on mount after db/crypto are ready. If the user opened an invite
  // link, decode the payload, confirm, and import. The fragment is cleared
  // afterwards so refreshes don't re-prompt.
  const inviteHandled = useRef(false);
  useEffect(() => {
    if (inviteHandled.current) return;
    if (typeof window === 'undefined') return;
    // The receiving half of sharing. Off with the rest of it: an invite link
    // should do nothing at all rather than half-work while the feature is not
    // offered — this is the one entry point a stranger can put in front of the
    // user, so it must not stay live when the buttons are gone.
    if (!SHARING_ENABLED) return;
    const hash = window.location.hash;
    if (!hashHasInvite(hash)) return;
    inviteHandled.current = true;
    const payload = decodeInviteLink(window.location.href);
    if (!payload) return;
    const ok = window.confirm(`Импортировать поток «${payload.name}»?`);
    try { history.replaceState(null, '', window.location.pathname + window.location.search); } catch {}
    if (ok) handleImportSharedFeed(payload);
  }, [handleImportSharedFeed]);

  // ── Nickname DB sync (cross-device via CRDT user_settings) ────────────
  const handleSetNickname = useCallback(async (name: string) => {
    setNickname(name);
    try {
      const encName = encrypt(name);
      await db.exec(`INSERT OR REPLACE INTO user_settings (key, value) VALUES ('nickname', ?)`, [encName]);
      showToast('Никнейм сохранён', 'success');
    } catch (err) {
      console.error('[settings] failed to persist nickname to DB', err);
    }
  }, [setNickname, encrypt, db]);

  useEffect(() => {
    const syncNickname = async () => {
      try {
        const rows = await db.execO(`SELECT value FROM user_settings WHERE key = 'nickname'`) as any[];
        if (rows.length > 0 && rows[0].value) {
          const dbNickname = decrypt(rows[0].value);
          if (dbNickname && dbNickname !== useCryptoRef.current.nickname) {
            setNickname(dbNickname);
          }
        }
      } catch { /* ignore decrypt errors */ }
    };
    syncNickname(); // load on startup
    const cleanupUpdate = db.onUpdate((_: any, __: any, tblName: string) => {
      if (tblName === 'user_settings') syncNickname();
    });
    const syncListener = () => syncNickname();
    SyncEvents.addEventListener('sync', syncListener);
    return () => { cleanupUpdate(); SyncEvents.removeEventListener('sync', syncListener); };
  }, [db, decrypt]); // setNickname intentionally omitted to avoid loop

  // ── Theme ──────────────────────────────────────────────────────────
  // Force light theme for the new minimalist design (reset old localStorage)
  const { theme, font, fontSize, setTheme: handleSetTheme, setFont, setFontSize } = useAppearance();

  // Auto-show "What's New" when APP_VERSION changes
  useEffect(() => {
    const seen = localStorage.getItem('sn_whats_new_seen');
    if (seen !== APP_VERSION) {
      setShowWhatsNew(true);
    }
  }, []);

  const handleCloseWhatsNew = () => {
    localStorage.setItem('sn_whats_new_seen', APP_VERSION);
    setShowWhatsNew(false);
  };

  // ── Note state ─────────────────────────────────────────────────────
  const [focusedTweetId, setFocusedTweetId] = useState<string | null>(null);
  // Snapshot reuses decrypted notes already loaded by App. No graph work until opened.
  const [graph, setGraph] = useState<{ id: string; feedId: string | null; feedName: string; notes: readonly Note[] } | null>(null);
  const [replyingToTweetId, setReplyingToTweetId] = useState<string | null>(null);
  const [editingTweet, setEditingTweet] = useState<any>(null);
  const [fullscreenDraft, setFullscreenDraft] = useState<FullscreenDraft | null>(null);
  const [copyNoteModal, setCopyNoteModal] = useState<{ noteId: string; sourceFeedId: string | null } | null>(null);
  const fullscreenDraftRef = useRef(fullscreenDraft);
  fullscreenDraftRef.current = fullscreenDraft;

  // Slot for a new top-level note (or a reply in the focused thread) — the
  // inline composer, its expand button, the hotkey and the mobile FAB all
  // compose into the same place, so they all autosave into the same slot.
  const rootDraftKey = draftKeyFor(activeFeedId, focusedTweetId);

  const openFullscreenDraft = useCallback((draft: FullscreenDraft) => {
    setFullscreenDraft(draft);
    if (window.innerWidth <= 640) {
      try { history.pushState({ mobileTab: mobileTabRef.current, fullscreenDraft: true, sheafy: true }, ''); } catch {}
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const closeFullscreenDraft = useCallback(() => {
    setFullscreenDraft(null);
  }, []);

  // Apply the saved custom background image (device-local) once on startup.
  React.useEffect(() => { initBgImage(); }, []);

  // Opt the origin's storage (OPFS db + IndexedDB backups) out of automatic
  // browser eviction. Without this, local data can be wiped under storage
  // pressure / Safari ITP — a real data-loss path for an E2EE app. Idempotent.
  React.useEffect(() => { void requestPersistentStorage(); }, []);

  // ── Scroll-to-top ─────────────────────────────────────────────────
  const [showScrollTop, setShowScrollTop] = React.useState(false);
  React.useEffect(() => {
    const el = document.querySelector('.main-content') as HTMLElement | null;
    if (!el) return;
    const onScroll = () => setShowScrollTop(el.scrollTop > 300);
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);
  const scrollToTop = () => {
    document.querySelector('.main-content')?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // ── Sidebar filters ────────────────────────────────────────────────
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTags, setSelectedTags] = useState<Set<string>>(new Set());
  const [selectedSkills, setSelectedSkills] = useState<Set<string>>(new Set());
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [dashboardStatusFilter, setDashboardStatusFilter] = useState<string | null>(null);

  // Picking a date in the calendar should take the user to the feed where the
  // filtered results are — on mobile the calendar lives on its own tab, so
  // without this the selection silently happens off-screen.
  const handleSelectDate = useCallback((date: string | null) => {
    setSelectedDate(date);
    if (date && typeof window !== 'undefined' && window.matchMedia?.('(max-width: 640px)').matches) {
      navigateTab('feed');
    }
  }, [navigateTab]);

  // ── Global goal banner — DISABLED ──────────────────────────────────
  // Removed as a redundant entity: a user who wants a quote/goal can just pin
  // a note instead. Kept commented (here + render block below) in case we
  // revisit and rework it; otherwise delete for good later. sn_goal in
  // localStorage is left untouched so an old value survives a re-enable.
  // const [goal, setGoal] = useState(() => localStorage.getItem('sn_goal') ?? '');
  // const [goalEditing, setGoalEditing] = useState(false);
  // const [goalDraft, setGoalDraft] = useState('');

  // ── Pomodoro ───────────────────────────────────────────────────────
  // Persist accumulated pomodoro minutes as a synthetic "done" note so they
  // contribute to skill XP via the existing useSkillStats pipeline. Skill name
  // defaults to "помодоро"; if the task this session was attached to has its
  // own skill, that name is used instead so the time credits to that skill.
  const handlePomodoroSessionComplete = useCallback(async (minutes: number, sessionTaskId: string | null) => {
    if (!db || minutes <= 0) return;
    let skillName = 'фокус';
    let noteFeedId: string | null = activeFeedId;
    if (sessionTaskId) {
      try {
        const rows = await db.execO(
          `SELECT properties, feed_id FROM notes WHERE id = ? AND is_deleted = 0`,
          [sessionTaskId]
        ) as any[];
        if (rows[0]) {
          noteFeedId = rows[0].feed_id ?? activeFeedId;
          const dec = rows[0].feed_id ? (s: string) => decryptForFeed(s, rows[0].feed_id) : decrypt;
          const props = JSON.parse(dec(rows[0].properties) || '{}');
          if (props.skill?.name) skillName = props.skill.name;
        }
      } catch { /* fall through with defaults */ }
    }
    const tgtEnc = noteFeedId ? (s: string) => encryptForFeed(s, noteFeedId!) : encrypt;
    const today = new Date();
    const yyyymmdd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const streakBonus = getStreakMultiplier();
    const noteProps = JSON.stringify({
      status: 'done',
      skill: { name: skillName, xp: minutes, streakBonus },
      completed_at: yyyymmdd,
      done_by: nostrPubKey,
      pomodoro: true,
    });
    const noteContent = JSON.stringify({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: `🍅 ${minutes} мин · ${skillName}` }] }],
    });
    const id = 'note-' + uid();
    const now = Date.now();
    try {
      await db.exec(
        `INSERT INTO notes (id, parent_id, author_id, content, sort_key, properties, feed_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
        [id, sessionTaskId, nostrPubKey || 'local-user', tgtEnc(noteContent), now.toString(), tgtEnc(noteProps), noteFeedId, now, now]
      );
    } catch (e) {
      if (handleFekError(e)) return;
      console.warn('Pomodoro session save failed:', e);
    }
  }, [db, activeFeedId, decrypt, decryptForFeed, encrypt, encryptForFeed, nostrPubKey]);

  const [pomodoroState, pomodoroActions] = usePomodoro({ onSessionComplete: handlePomodoroSessionComplete });

  // ── Streak (daily login + XP multiplier) ──────────────────────────
  const streak = useStreak();
  const feedNotes = useNotes(null, activeFeedId, !!activeFeedId || loadedFeeds?.length === 0);
  const allNotes = feedNotes.loading ? EMPTY_NOTES : feedNotes.notes;
  const firstPageReady = feedNotes.notes.length > 0 || !feedNotes.loading;
  const { grandTotalXp } = useSkillStats(firstPageReady);
  // Mirror current streak multiplier into the bridge module so virtualised
  // components (NoteCard / status-transition util) can read it synchronously
  // at the moment of done-transition without prop drilling.
  useEffect(() => {
    setStreakMultiplier(streak.multiplier);
  }, [streak.multiplier]);

  // Restore pomodoro task title after reload — taskId persists in localStorage,
  // but the title is plaintext content that we couldn't safely cache. Look it
  // up from the (already-decrypted) notes once they're available.
  useEffect(() => {
    if (!pomodoroState.taskId || pomodoroState.taskTitle) return;
    const note = allNotes.find(n => n.id === pomodoroState.taskId);
    if (note) {
      const title = extractPlainText(note.content).slice(0, 60) || 'Задача';
      pomodoroActions.setTaskTitle(title);
    }
  }, [pomodoroState.taskId, pomodoroState.taskTitle, allNotes, pomodoroActions]);

  const allTags = React.useMemo(() => {
    const s = new Set<string>();
    allNotes.forEach(n => extractTags(n.content).forEach(t => s.add(t)));
    return [...s].sort();
  }, [allNotes]);

  const activeDays = React.useMemo(() => {
    const s = new Set<string>();
    allNotes.forEach(n => s.add(new Date(n.created_at).toISOString().slice(0, 10)));
    return s;
  }, [allNotes]);

  // Inbox (date-grouped overdue/today/tomorrow/...) — also used by the
  // dashboard quest-log block (RPG mode).
  const inboxData = useInbox(firstPageReady);

  // Quest-log shortlist for the DashboardPanel: overdue + today only.
  // Tomorrow's quests live in the full quest list (Профиль/Квесты tab) —
  // showing them here makes the section feel "never done" once today's
  // quests are completed.
  const questLogShortlist = React.useMemo(() => {
    const out: Array<{ id: string; text: string; feedId: string | null; bucket: 'overdue' | 'today' | 'tomorrow' }> = [];
    const order: Array<'overdue' | 'today'> = ['overdue', 'today'];
    for (const bucket of order) {
      const group = inboxData.groups.find(g => g.bucket === bucket);
      if (!group) continue;
      for (const it of group.items) {
        if (!it.skill) continue;
        if (out.length >= 6) break;
        out.push({ id: it.id, text: it.text, feedId: it.feedId, bucket });
      }
      if (out.length >= 6) break;
    }
    return out;
  }, [inboxData]);

  // «Оценка»: today's plan across every feed (overdue counts — it's still on
  // today's plate) and the estimate of the task attached to the timer.
  const dayPlan = React.useMemo(() => planFor(
    inboxData.groups
      .filter(g => g.bucket === 'overdue' || g.bucket === 'today')
      .flatMap(g => g.items.map(it => ({ estimate: it.estimate, sessions: it.sessions ?? 0 }))),
  ), [inboxData]);
  const activeTaskEstimate = React.useMemo(() => {
    if (!pomodoroState.taskId) return null;
    for (const g of inboxData.groups) {
      const it = g.items.find(i => i.id === pomodoroState.taskId);
      if (it) return it.estimate ? { estimate: it.estimate, sessions: it.sessions ?? 0 } : null;
    }
    return null;
  }, [inboxData, pomodoroState.taskId]);

  const navigateToQuest = React.useCallback((noteId: string, feedId: string | null) => {
    if (feedId && feedId !== activeFeedId) setActiveFeedId(feedId);
    setFocusedTweetId(noteId);
    if (isMobileRef.current) navigateTab('feed');
  }, [activeFeedId, navigateTab]);

  // Dashboard stats computed from already-decrypted allNotes — no extra DB round-trip.
  const dashboardStats = React.useMemo(() => {
    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    let todoToday = 0, doingToday = 0, doneToday = 0, somedayCount = 0, futureCount = 0;
    for (const n of allNotes) {
      let props: any = {};
      try { props = JSON.parse(n.properties || '{}'); } catch { continue; }
      const status = props.status;
      if (!status || status === 'none' || status === 'note' || status === 'archived') continue;
      if (status === 'todo') {
        const noteDate = props.date ? props.date.slice(0, 10) : null;
        if (!noteDate) somedayCount++;
        else if (noteDate <= todayStr) todoToday++;
        else futureCount++;
      } else if (status === 'doing') {
        doingToday++;
      } else if (status === 'done') {
        const completedAt = props.completed_at ? props.completed_at.slice(0, 10) : null;
        if (completedAt === todayStr) doneToday++;
      }
    }
    return { todoToday, doingToday, doneToday, totalToday: todoToday + doingToday + doneToday, somedayCount, futureCount };
  }, [allNotes]);

  const toggleTag = (tag: string) => {
    setSelectedTags(prev => {
      const next = new Set(prev);
      if (next.has(tag)) next.delete(tag); else next.add(tag);
      return next;
    });
  };
  const toggleSkill = (skill: string) => {
    setSelectedSkills(prev => {
      const next = new Set(prev);
      if (next.has(skill)) next.delete(skill); else next.add(skill);
      return next;
    });
  };

  // Per-skill open/done counts. Used by RightSidebar to render the skills
  // panel sorted by activity ("open" = todo + doing).
  const skillStats = React.useMemo(() => {
    const m = new Map<string, { open: number; done: number }>();
    for (const n of allNotes) {
      let props: any = {};
      try { props = JSON.parse(n.properties || '{}'); } catch { continue; }
      const skill = props.skill;
      if (!skill || typeof skill.name !== 'string') continue;
      const status = props.status;
      const cur = m.get(skill.name) || { open: 0, done: 0 };
      if (status === 'todo' || status === 'doing') cur.open += 1;
      else if (status === 'done') cur.done += 1;
      m.set(skill.name, cur);
    }
    return [...m.entries()]
      .map(([name, v]) => ({ name, open: v.open, done: v.done }))
      .sort((a, b) => (b.open - a.open) || a.name.localeCompare(b.name));
  }, [allNotes]);

  // ── CRUD ───────────────────────────────────────────────────────────
  // Feed-aware encrypt helper — uses FEK when available
  const {
    handleFekError,
    insertRootNote, handleInlineReply, insertNoteTree, handleEditSubmit,
    handleRenameTag, handleRenameSkill, executeCopyNote,
  } = useNoteWriters({
    activeFeedId, focusedTweetId, allNotes,
    setReplyingToTweetId, setEditingTweet, setCopyNoteModal,
  });

  const focusedTweetPropsStr = React.useMemo(() => {
    if (!focusedTweetId) return undefined;
    const parent = allNotes.find(n => n.id === focusedTweetId);
    if (!parent) return undefined;
    try {
      const pp = JSON.parse(parent.properties || '{}');
      return JSON.stringify({ status: childNoteStatus(pp) });
    } catch { return undefined; }
  }, [focusedTweetId, allNotes]);

  // ── Export / Import ────────────────────────────────────────────────
  const {
    exportFeedMD: handleExportFeedMD,
    exportAllMD: handleExportAllMD,
  } = useExportImport();

  const {
    backupList,
    createBackup: handleCreateBackup,
    backupBeforeUpdate,
    restoreBackup: handleRestoreBackup,
    deleteBackup: handleDeleteBackup,
    exportFile: handleExport,
    importFile: handleImport,
  } = useBackupActions({ activeFeedId });

  const activeFeed = feeds.find(f => f.id === activeFeedId);
  const myFeedRole = useFeedRole(activeFeedId, nostrPubKey);

  // ── Global hotkeys ─────────────────────────────────────────────────────
  // Dispatcher (window keydown → command bus) mounted once; App owns the global
  // commands, Feed registers its feed-scoped ones (j/k, kanban, collapse).
  useHotkeyDispatcher();

  const resetAllFilters = useCallback(() => {
    setSearchQuery('');
    setSelectedTags(new Set());
    setSelectedSkills(new Set());
    setSelectedDate(null);
    setDashboardStatusFilter(null);
  }, []);

  useCommand('note.new', () => {
    if (myFeedRole === 'reader') return;
    openFullscreenDraft({ ast: '', propsJson: '{}', onSubmit: insertRootNote, draftKey: rootDraftKey });
  });
  useCommand('search.focus', () => {
    (document.querySelector('.search-bar') as HTMLInputElement | null)?.focus();
  });
  useCommand('filters.reset', resetAllFilters);
  useCommand('settings.open', () => setShowSettings(true));
  useCommand('ai.toggle', () => {
    if (isMobileRef.current) navigateTab(mobileTabRef.current === 'chat' ? 'feed' : 'chat');
    else setAiChatOpen(o => !o);
  });
  useCommand('feed.next', () => {
    if (feeds.length === 0) return;
    const i = feeds.findIndex(f => f.id === activeFeedId);
    const next = feeds[(i + 1 + feeds.length) % feeds.length];
    if (next) { setActiveFeedId(next.id); setFocusedTweetId(null); }
  });
  useCommand('feed.prev', () => {
    if (feeds.length === 0) return;
    const i = feeds.findIndex(f => f.id === activeFeedId);
    const prev = feeds[(i - 1 + feeds.length) % feeds.length];
    if (prev) { setActiveFeedId(prev.id); setFocusedTweetId(null); }
  });
  useCommand('pomodoro.startPause', () => {
    if (pomodoroState.phase === 'idle') pomodoroActions.start();
    else if (pomodoroState.isRunning) pomodoroActions.pause();
    else pomodoroActions.resume();
  });

  const iconBtn: React.CSSProperties = {
    background: 'transparent',
    border: '1px solid var(--line)',
    color: 'var(--text-sub)',
    padding: '3px 10px',
    borderRadius: 'var(--radius)',
    cursor: 'pointer',
    fontSize: '0.78rem',
    whiteSpace: 'nowrap',
    fontFamily: 'var(--font-body)',
    fontWeight: 500,
    transition: 'background 0.12s, color 0.12s',
  };

  return (
    <div
      className="app-root"
      style={{ display: 'flex', background: 'var(--bg-page)' }}
      data-mobile-tab={mobileTab}
      onTouchStart={(e) => {
        touchStartX.current = e.touches[0].clientX;
        touchStartY.current = e.touches[0].clientY;
      }}
      onTouchEnd={(e) => {
        if (!isMobileRef.current) return;
        const dx = e.changedTouches[0].clientX - touchStartX.current;
        const dy = e.changedTouches[0].clientY - touchStartY.current;
        const target = e.target as Element;
        if (target.closest?.('.note-card-swipeable')) return;
        // Dragging to select text inside an editor or input is a horizontal
        // gesture too — it must never be read as "close" / "switch tab".
        if (target.closest?.('.ProseMirror, input, textarea')) return;
        // Code in a chat answer scrolls sideways; that's not a tab switch.
        if (target.closest?.('.ai-chat-panel pre')) return;
        // The feeds sheet sits over the tabs; a sideways swipe there isn't a tab switch.
        if (target.closest?.('.mobile-feeds-sheet-root')) return;
        // Skip edge swipes (< 20px from edge) — let Android system back gesture handle those
        if (touchStartX.current < 20 || touchStartX.current > window.innerWidth - 20) return;
        if (Math.abs(dx) > 60 && Math.abs(dy) < 40 && Math.abs(dx) > Math.abs(dy) * 2.2) {
          // Fullscreen editor open: right→left swipe closes it
          if (fullscreenDraftRef.current) {
            if (dx < 0) closeFullscreenDraft();
            return;
          }
          const tabs: MobileTab[] = ['dashboard', 'feed', 'calendar'];
          if (rpgEnabled) tabs.push('profile');
          if (AI_CHAT_ENABLED) tabs.push('chat');
          const idx = tabs.indexOf(mobileTabRef.current as any);
          // right→left (dx < 0) = "back" = lower index (Dashboard direction)
          // left→right (dx > 0) = "forward" = higher index (Calendar direction)
          if (dx < 0 && idx > 0) navigateTab(tabs[idx - 1]);
          else if (dx > 0 && idx < tabs.length - 1) navigateTab(tabs[idx + 1]);
        }
      }}
    >
      {/* User-chosen background image (device-local). Fixed backmost layer;
          visible only when set (see index.css [data-user-bg]). */}
      <div className="sn-user-bg" aria-hidden="true" />
      {/* ── Feeds sidebar ── */}
      <FeedsSidebar
        loadDueCounts={firstPageReady}
        feeds={feeds}
        activeFeedId={activeFeedId}
        onSelect={id => { setActiveFeedId(id); setFocusedTweetId(null); setReplyingToTweetId(null); if (isMobileRef.current) navigateTab('feed'); }}
        onCreateFeed={handleCreateFeed}
        onUpdateFeed={handleUpdateFeed}
        onDeleteFeed={handleDeleteFeed}
        onImportSharedFeed={handleImportSharedFeed}
        onShareFeed={handleShareFeed}
        onArchiveFeed={handleArchiveFeed}
        onExportFeedMD={handleExportFeedMD}
      />

      {/* ── Dashboard panel ── */}
      <DashboardPanel
        activeStatusFilter={dashboardStatusFilter}
        onStatusFilter={(status) => {
          setDashboardStatusFilter(status);
          if (status !== null && isMobileRef.current) navigateTab('feed');
        }}
        stats={dashboardStats}
        pomodoro={pomodoroState}
        pomodoroActions={pomodoroActions}
        streak={streak}
        onOpenSkills={rpgEnabled ? () => navigateTab('profile') : undefined}
        nickname={nickname}
        grandTotalXp={grandTotalXp}
        questLog={questLogShortlist}
        dayPlan={dayPlan}
        activeTaskEstimate={activeTaskEstimate}
        onOpenQuestLog={() => navigateTab('profile')}
        onNavigateToNote={navigateToQuest}
      />

      {/* ── Main content ── */}
      <div className="main-content" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', padding: '0.75rem 1.5rem', boxSizing: 'border-box', alignItems: 'center', background: 'transparent', overflowY: 'auto' }}>
        {/* Header */}
        <header className="app-header" style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '1rem', flexShrink: 0, width: '100%', borderBottom: '1px solid var(--line)', paddingBottom: '12px' }}>
          {IS_TEST_BUILD && <span style={{ width: '100%', fontSize: '0.7rem', color: 'var(--text-sub)' }}>Sheafy Test · Тестовая версия</span>}
          {/* Mobile: back to feeds list (normal) or back from thread */}
          {focusedTweetId ? (
            <button
              className="mobile-feeds-btn"
              onClick={() => { setFocusedTweetId(null); setReplyingToTweetId(null); }}
              style={{ display: 'none', background: 'none', border: 'none', color: 'var(--text-sub)', cursor: 'pointer', padding: '4px 6px 4px 0', alignItems: 'center', gap: '4px' }}
            >
              <IconArrowLeft size={16} />
              Назад
            </button>
          ) : (
            <button
              className="mobile-feeds-btn"
              onClick={() => setMobileFeedsOpen(true)}
              style={{ display: 'none', background: 'none', border: 'none', color: 'var(--text-faint)', cursor: 'pointer', padding: '4px 6px 4px 0', fontSize: '0.8rem', alignItems: 'center', gap: '4px' }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 18l-6-6 6-6"/></svg>
              Потоки
            </button>
          )}
          <h1 className="app-header-title" style={{ margin: 0, fontSize: '1.05rem', fontWeight: 600, color: 'var(--text)', flexShrink: 1, minWidth: 0, letterSpacing: '-0.01em', display: 'flex', alignItems: 'center', overflow: 'hidden', gap: '6px' }}>
            {(() => {
              const avatar = activeFeed?.avatar ?? null;
              if (!avatar) return null;
              const LIcon = parseLucideAvatar(avatar);
              if (LIcon) return <LIcon size={16} style={{ flexShrink: 0, color: focusedTweetId ? 'var(--text-faint)' : 'var(--text)' }} />;
              return <img src={avatar} onError={(e) => (e.currentTarget.style.display = 'none')} style={{ width: '1.2rem', height: '1.2rem', objectFit: 'cover', borderRadius: '50%', flexShrink: 0, opacity: focusedTweetId ? 0.5 : 1 }} />;
            })()}
            {focusedTweetId ? (
              <>
                {/* Desktop: clickable feed name as breadcrumb */}
                <button
                  onClick={() => { setFocusedTweetId(null); setReplyingToTweetId(null); }}
                  title="Назад"
                  className="app-header-crumb-btn"
                  style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--text-faint)', fontWeight: 600, fontSize: '1.05rem', letterSpacing: '-0.01em', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}
                >
                  {activeFeed?.name || 'Sheafy'}
                </button>
                <span className="app-header-crumb-sep" style={{ color: 'var(--text-faint)', fontSize: '0.8rem', flexShrink: 0 }}>/</span>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flexShrink: 1 }}>ветка</span>
              </>
            ) : (
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{activeFeed?.name || 'Sheafy'}</span>
            )}
          </h1>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
            {/* Mobile search icon */}
            <button
              className="mobile-search-btn"
              onClick={() => setMobileSearchOpen(v => !v)}
              aria-label="Поиск"
              style={{ background: 'none', border: 'none', color: mobileSearchOpen ? 'var(--text)' : 'var(--text-faint)', cursor: 'pointer', padding: '4px', display: 'none', alignItems: 'center' }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
              </svg>
            </button>
            {/* Mobile feed view-options (hamburger) — opens the bottom-sheet in Feed */}
            <button
              className="mobile-feedopts-btn"
              onClick={() => setFeedOptionsOpen(true)}
              aria-label="Вид потока"
              style={{ position: 'relative', background: 'none', border: 'none', color: 'var(--text-faint)', cursor: 'pointer', padding: '4px', display: 'none', alignItems: 'center' }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/>
              </svg>
              {feedOptionsActive && <span style={{ position: 'absolute', top: '2px', right: '2px', width: '8px', height: '8px', borderRadius: '50%', background: 'var(--accent)', border: '2px solid var(--bg-page)', boxSizing: 'content-box' }} />}
            </button>
            {nostrPubKey && (
              <span
                className="header-npub"
                onClick={() => setShowSettings(true)}
                style={{ fontSize: '0.7rem', color: 'var(--text-faint)', cursor: 'pointer', fontFamily: 'var(--font-mono)', padding: '2px 6px', border: '1px solid var(--line)', borderRadius: 'var(--radius)' }}
              >
                {nostrPubKey.slice(0, 6)}…{nostrPubKey.slice(-4)}
              </span>
            )}
            {AI_CHAT_ENABLED && (
              <button
                className="ai-chat-toggle"
                onClick={() => setAiChatOpen(o => !o)}
                aria-label="Разговор с потоком"
                title="Разговор с потоком"
                style={{ ...iconBtn, display: 'flex', alignItems: 'center', justifyContent: 'center', color: aiChatOpen ? 'var(--accent)' : undefined }}
              ><IconChat size={14} /></button>
            )}
            <button onClick={() => setShowSettings(true)} style={{ ...iconBtn, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><IconSettings size={14} /></button>
          </div>
        </header>
        <Suspense fallback={null}>
          {showSettings && (
            <SettingsModal
              onClose={() => { setShowSettings(false); setSettingsSection(undefined); }}
              initialSection={settingsSection}
              onExport={handleExport}
              onImport={handleImport}
              font={font}
              setFont={setFont}
              fontOptions={Object.keys(FONT_FAMILIES)}
              fontSize={fontSize}
              setFontSize={setFontSize}
              theme={theme}
              setTheme={handleSetTheme}
              onSetNickname={handleSetNickname}
              onExportMD={handleExportAllMD}
              backups={backupList}
              onCreateBackup={handleCreateBackup}
              onRestoreBackup={handleRestoreBackup}
              onDeleteBackup={handleDeleteBackup}
              onWhatsNew={() => { setShowSettings(false); setShowWhatsNew(true); }}
            />
          )}
          {showWhatsNew && <WhatsNewModal onClose={handleCloseWhatsNew} />}
        </Suspense>

        {/* Mobile search bar */}
        {mobileSearchOpen && (
          <div className="mobile-search-bar">
            <SearchBar value={searchQuery} onChange={setSearchQuery} autoFocus />
            {allTags.length > 0 && (
              <div style={{ marginTop: '10px' }}>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                  {allTags.map(tag => (
                    <span
                      key={tag}
                      className={`tag-pill${selectedTags.has(tag) ? ' active' : ''}`}
                      onClick={() => toggleTag(tag)}
                    >{tag}</span>
                  ))}
                  {selectedTags.size > 0 && (
                    <button
                      onClick={() => setSelectedTags(new Set())}
                      style={{ background: 'transparent', border: '1px solid var(--line)', color: 'var(--text-faint)', borderRadius: 'var(--radius)', padding: '2px 8px', fontSize: '0.72rem', cursor: 'pointer', fontFamily: 'var(--font-body)', display: 'flex', alignItems: 'center', gap: '4px' }}
                    ><IconX size={11} /> Сбросить</button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Editor + Feed */}
        <div className="feed-area" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '0.75rem', width: '100%', maxWidth: '760px' }}>
          {/* Search — top of the feed column (desktop). Mobile keeps its own
              top-bar search toggle, so this is hidden there via mobile-editor-hide. */}
          <div className="mobile-editor-hide" style={{ flexShrink: 0 }}>
            <SearchBar value={searchQuery} onChange={setSearchQuery} placeholder="Поиск по потоку..." />
          </div>
          <div className="mobile-editor-hide">
            {myFeedRole !== 'reader' && (
              <div style={{ flexShrink: 0 }}>
                <TweetEditor
                  key={`${activeFeedId ?? 'none'}:${focusedTweetId || 'root'}`}
                  placeholder={focusedTweetId ? 'Оставить ответ в ветке...' : 'Что происходит?'}
                  buttonText="Шифнуть"
                  onSubmit={insertRootNote}
                  autoFocus
                  feedId={activeFeedId}
                  initialPropsStr={focusedTweetPropsStr}
                  draftKey={rootDraftKey}
                  onExpand={(ast, pj) => {
                    openFullscreenDraft({ ast, propsJson: pj, onSubmit: insertRootNote, draftKey: rootDraftKey });
                  }}
                />
              </div>
            )}
            {myFeedRole === 'reader' && (
              <div style={{ fontSize: '0.78rem', color: 'var(--text-faint)', padding: '8px 12px', border: '1px solid var(--line)', borderRadius: 'var(--radius)', background: 'var(--bg-hover)', textAlign: 'center' }}>
                Только чтение — вы добавлены как читатель этого потока
              </div>
            )}
          </div>
          {/* ── Goal banner — DISABLED (may revisit & rework, or remove for good) ──
              Dropped as a redundant entity — pin a note for a quote/goal instead.
              To re-enable: uncomment the goal state near the top of this component
              and the block below. */}
          {/*
          {!focusedTweetId && (goalEditing ? (
            <input
              className="sn-goal-banner"
              autoFocus
              value={goalDraft}
              onChange={e => setGoalDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  const v = goalDraft.trim();
                  setGoal(v);
                  localStorage.setItem('sn_goal', v);
                  setGoalEditing(false);
                } else if (e.key === 'Escape') {
                  setGoalEditing(false);
                }
              }}
              onBlur={() => {
                const v = goalDraft.trim();
                setGoal(v);
                localStorage.setItem('sn_goal', v);
                setGoalEditing(false);
              }}
              placeholder="Моя цель..."
              style={{
                width: '100%', boxSizing: 'border-box',
                background: 'transparent',
                border: 'none', borderBottom: '1px solid var(--accent)',
                color: 'var(--text)', fontSize: '0.82rem',
                fontFamily: 'var(--font-body)', padding: '6px 0',
                outline: 'none',
              }}
            />
          ) : (
            <div
              className="sn-goal-banner"
              onClick={() => { setGoalDraft(goal); setGoalEditing(true); }}
              title="Нажми чтобы изменить цель"
              style={{
                fontSize: '0.82rem',
                color: goal ? 'var(--text-sub)' : 'var(--text-faint)',
                fontStyle: goal ? 'normal' : 'italic',
                cursor: 'text',
                padding: '4px 0',
                borderBottom: '1px solid transparent',
                transition: 'border-color 0.15s, color 0.15s',
                userSelect: 'none',
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
              }}
              onMouseEnter={e => { (e.currentTarget as HTMLElement).style.borderBottomColor = 'var(--line)'; }}
              onMouseLeave={e => { (e.currentTarget as HTMLElement).style.borderBottomColor = 'transparent'; }}
            >
              {goal || '+ Добавить цель'}
            </div>
          ))}
          */}

          <Feed
            rootNotes={feedNotes}
            parentId={focusedTweetId}
            feedId={activeFeedId}
            localNpub={nostrPubKey}
            myRole={myFeedRole}
            onNoteClick={(id) => { setFocusedTweetId(id); setReplyingToTweetId(null); }}
            onOpenGraph={IS_TEST_BUILD && !feedNotes.loading ? (id) => setGraph({ id, feedId: activeFeedId, feedName: feeds.find(f => f.id === activeFeedId)?.name || 'Поток', notes: allNotes }) : undefined}
            replyingToId={replyingToTweetId}
            editingNote={editingTweet}
            onStartReply={(id) => {
              if (isMobile) {
                openFullscreenDraft({ ast: '', propsJson: '{}', onSubmit: (ast, pj) => handleInlineReply(id, ast, pj), draftKey: draftKeyFor(activeFeedId, id) });
              } else {
                setReplyingToTweetId(id);
              }
            }}
            onCancelReply={() => setReplyingToTweetId(null)}
            onSubmitReply={handleInlineReply}
            onStartEdit={(note) => {
              if (isMobile) {
                openFullscreenDraft({
                  ast: note.content,
                  propsJson: note.properties,
                  onSubmit: (ast, pj) => handleEditSubmit(note.id, ast, pj),
                  draftKey: editDraftKeyFor(note.id),
                  draftBase: note.updated_at,
                });
              } else {
                setEditingTweet(note);
              }
            }}
            onCancelEdit={() => setEditingTweet(null)}
            onSubmitEdit={handleEditSubmit}
            searchQuery={searchQuery}
            selectedTags={selectedTags}
            selectedSkills={selectedSkills}
            selectedDate={selectedDate}
            statusFilter={dashboardStatusFilter}
            onResetFilters={resetAllFilters}
            onStartPomodoro={(taskId, taskTitle) => pomodoroActions.start(taskId, taskTitle)}
            onCopyNote={(noteId) => setCopyNoteModal({ noteId, sourceFeedId: activeFeedId })}
            optionsMenuOpen={feedOptionsOpen}
            onOptionsMenuOpenChange={setFeedOptionsOpen}
            onViewOptionsActiveChange={setFeedOptionsActive}
          />
        </div>
      </div>

      {/* Right sidebar — sibling of main-content so it can be independently shown on mobile */}
      <RightSidebar
        selectedDate={selectedDate}
        setSelectedDate={handleSelectDate}
        activeDays={activeDays}
        allTags={allTags}
        selectedTags={selectedTags}
        toggleTag={toggleTag}
        skillStats={skillStats}
        selectedSkills={selectedSkills}
        toggleSkill={toggleSkill}
        onRenameTag={handleRenameTag}
        onRenameSkill={handleRenameSkill}
      />

      {fullscreenDraft && (
        <TweetEditor
          placeholder="Что происходит?"
          initialAst={fullscreenDraft.ast}
          initialPropsStr={fullscreenDraft.propsJson}
          onSubmit={(ast, pj) => { fullscreenDraft.onSubmit(ast, pj); closeFullscreenDraft(); }}
          onCancel={closeFullscreenDraft}
          autoFocus
          zenMode={true}
          feedId={activeFeedId}
          draftKey={fullscreenDraft.draftKey}
          draftBase={fullscreenDraft.draftBase}
        />
      )}

      {/* ── Mobile FAB (hidden while scroll-to-top is visible to avoid stacking) ── */}
      {myFeedRole !== 'reader' && !showScrollTop && (
        <button
          className="mobile-fab"
          onClick={() => openFullscreenDraft({ ast: '', propsJson: '{}', onSubmit: insertRootNote, draftKey: rootDraftKey })}
          aria-label="Новый шиф"
        >
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
          </svg>
        </button>
      )}

      {/* ── Scroll to top ── */}
      {showScrollTop && (
        <button
          className="scroll-to-top-btn"
          onClick={scrollToTop}
          aria-label="Наверх"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 15l-6-6-6 6"/>
          </svg>
        </button>
      )}

      {/* ── Mobile feeds sheet ── */}
      {mobileFeedsOpen && (
        <MobileFeedsSheet onClose={closeMobileFeeds}>
          <FeedsSidebar
            loadDueCounts={firstPageReady}
            variant="sheet"
            feeds={feeds}
            activeFeedId={activeFeedId}
            onSelect={id => { setActiveFeedId(id); setFocusedTweetId(null); setReplyingToTweetId(null); navigateTab('feed'); }}
            onCreateFeed={handleCreateFeed}
            onUpdateFeed={handleUpdateFeed}
            onDeleteFeed={handleDeleteFeed}
            onImportSharedFeed={handleImportSharedFeed}
            onShareFeed={handleShareFeed}
            onArchiveFeed={handleArchiveFeed}
            onExportFeedMD={handleExportFeedMD}
          />
        </MobileFeedsSheet>
      )}

      {/* ── Mobile tab bar ── */}
      <nav className="mobile-tab-bar">
        {([
          {
            id: 'dashboard' as const, label: 'Дела',
            icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>,
          },
          {
            id: 'feed' as const, label: 'Лента',
            icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6"/></svg>,
          },
          {
            id: 'calendar' as const, label: 'Фильтры',
            icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>,
          },
          ...(AI_CHAT_ENABLED ? [{
            id: 'chat' as const, label: 'Спросить',
            icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>,
          }] : []),
          ...(rpgEnabled ? [{
            id: 'profile' as const, label: 'Профиль',
            icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21v-1a7 7 0 0114 0v1"/></svg>,
          }] : []),
        ]).map(tab => (
          <button
            key={tab.id}
            className={`mobile-tab-btn${mobileTab === tab.id ? ' active' : ''}`}
            onClick={() => navigateTab(tab.id)}
          >
            {tab.icon}
            <span>{tab.label}</span>
          </button>
        ))}
      </nav>

      {/* ── AI chat: desktop drawer / mobile `chat` tab. Stays mounted while
          hidden so the conversation survives closing it. ── */}
      {AI_CHAT_ENABLED && (
        <AiChatPanel
          active={isMobile ? mobileTab === 'chat' : aiChatOpen}
          onClose={() => (isMobile ? navigateTab('feed') : setAiChatOpen(false))}
          feed={feeds.find(f => f.id === activeFeedId) ?? null}
          notes={allNotes}
          focusedNoteId={focusedTweetId}
          onSave={insertRootNote}
          onCreateNotes={insertNoteTree}
          onOpenSettings={() => { setSettingsSection('ai'); setShowSettings(true); }}
        />
      )}

      {NoteGraph && graph && <Suspense fallback={<div className="sn-portal-graph-loading" role="status" style={{ position: 'fixed', inset: 0, zIndex: 6000, background: 'var(--bg)', color: 'var(--text)', padding: '2rem' }}>Открываем карту… <button onClick={() => setGraph(null)}>Отмена</button></div>}>
        <NoteGraph initialId={graph.id} feedId={graph.feedId} feedName={graph.feedName} notes={graph.notes}
          onClose={() => setGraph(null)}
          onOpenNote={id => { setGraph(null); setFocusedTweetId(id); setReplyingToTweetId(null); navigateTab('feed'); }} />
      </Suspense>}

      {/* ── Profile / Overview screen ── */}
      {mobileTab === 'profile' && rpgEnabled && (
        <OverviewScreen
          feeds={feeds}
          onBack={() => navigateTab('feed')}
          onNavigateToNote={async (noteId, feedId) => {
            if (feedId && feedId !== activeFeedId) setActiveFeedId(feedId);
            setFocusedTweetId(noteId);
            navigateTab('feed');
          }}
        />
      )}

      {lightboxEntry && (
        <Suspense fallback={null}>
          <Lightbox url={lightboxEntry.url} name={lightboxEntry.name} onClose={() => setLightboxEntry(null)} />
        </Suspense>
      )}
      {copyNoteModal && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 5000, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }}
          onClick={() => setCopyNoteModal(null)}
        >
          <div
            data-modal-panel
            style={{ background: 'var(--bg)', border: '1px solid var(--line-strong)', borderRadius: 'var(--radius)', padding: '20px', minWidth: '260px', maxWidth: '380px', width: '100%' }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ fontWeight: 600, fontSize: '0.92rem', marginBottom: '4px' }}>
              Копировать в поток
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-sub)', marginBottom: '14px' }}>
              Шиф и все его ответы будут скопированы в выбранный поток
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {feeds
                .filter(f => f.id !== copyNoteModal.sourceFeedId && !f.is_archived)
                .map(f => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => executeCopyNote(copyNoteModal.noteId, copyNoteModal.sourceFeedId, f.id)}
                    style={{
                      background: 'var(--bg-hover)', border: '1px solid var(--line)', borderRadius: '6px',
                      padding: '10px 14px', textAlign: 'left', cursor: 'pointer',
                      fontSize: '0.85rem', color: 'var(--text)', fontFamily: 'var(--font-body)',
                      transition: 'border-color 0.1s',
                    }}
                    onMouseEnter={e => (e.currentTarget.style.borderColor = 'var(--accent)')}
                    onMouseLeave={e => (e.currentTarget.style.borderColor = 'var(--line)')}
                  >
                    {f.name || f.id}
                  </button>
                ))
              }
              {feeds.filter(f => f.id !== copyNoteModal.sourceFeedId && !f.is_archived).length === 0 && (
                <div style={{ fontSize: '0.8rem', color: 'var(--text-faint)', textAlign: 'center', padding: '12px 0' }}>
                  Нет других лент
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => setCopyNoteModal(null)}
              style={{
                marginTop: '14px', width: '100%', background: 'transparent', border: '1px solid var(--line)',
                borderRadius: '6px', padding: '8px', fontSize: '0.8rem', color: 'var(--text-faint)',
                cursor: 'pointer', fontFamily: 'var(--font-body)',
              }}
            >
              Отмена
            </button>
          </div>
        </div>
      )}
      <ToastContainer />
      <UpdatePrompt backupBeforeUpdate={backupBeforeUpdate} />
      <RpgBanner />
    </div>
  );
}

export default App;
