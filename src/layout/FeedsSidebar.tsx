import React, { useState, useRef, useCallback, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { IconX } from '../components/icons';
import { encodeInviteLink, decodeInviteLink, signInvitePayload, type InvitePayload } from '../sharing/inviteLink';
import { QRCodeCanvas } from '../components/QRCode';
import { showToast } from '../components/Toast';
import {
  encryptPayloadForPubkey, decryptPayloadForMe, isPubkeyEnvelope,
} from '../sharing/pubkeyEnvelope';
import type { Feed as FeedData } from '../db/hooks';
import { useFeedDueCounts, type FeedDue } from '../db/useFeedDueCounts';

const FEED_ORDER_KEY = 'sn_feed_order';

function loadFeedOrder(): string[] {
  try { return JSON.parse(localStorage.getItem(FEED_ORDER_KEY) || '[]'); } catch { return []; }
}

function saveFeedOrder(ids: string[]) {
  try { localStorage.setItem(FEED_ORDER_KEY, JSON.stringify(ids)); } catch { }
}

function applyOrder(feeds: FeedData[], order: string[]): FeedData[] {
  if (!order.length) return feeds;
  const map = new Map(feeds.map(f => [f.id, f]));
  const sorted: FeedData[] = [];
  // first: feeds in stored order
  for (const id of order) {
    const f = map.get(id);
    if (f) { sorted.push(f); map.delete(id); }
  }
  // then: any new feeds not yet in order (appended at end)
  for (const f of map.values()) sorted.push(f);
  return sorted;
}
import { useCrypto } from '../crypto/CryptoContext';
import { SHARING_ENABLED } from '../featureFlags';
import {
  Notebook, FileText, ScrollText, BookOpen,
  Code2, Terminal, Braces, Hash,
  Music, Camera, ImageIcon, Video,
  MessageCircle, Mail, Send, AtSign,
  Folder, Tag, Archive, Bookmark,
  Star, Heart, Briefcase, Globe,
  Zap, Flame, Coffee, Moon,
  Rocket, Trophy, Layers, Link2,
  type LucideIcon,
} from 'lucide-react';

// ─── Helpers ──────────────────────────────────────────────────────────
const FEED_COLORS = [
  // muted hues
  '#6b4444', '#6b5533', '#556b33', '#336b4a', '#33576b', '#334a6b', '#4a336b', '#6b3355',
  // neutrals
  '#37352f', '#4a4a4a', '#606a7b', '#787774', '#868e96', '#a3a6ad', '#b1b1ae', '#c9cbd0',
];
// New feeds draw from the hues only — a random grey reads as an empty placeholder.
const randomColor = () => FEED_COLORS[Math.floor(Math.random() * 8)];

// Lucide icons stored as "lucide:Name" in the avatar field — no extra column needed
const FEED_ICONS: { name: string; Icon: LucideIcon }[] = [
  { name: 'Notebook', Icon: Notebook },
  { name: 'FileText', Icon: FileText },
  { name: 'ScrollText', Icon: ScrollText },
  { name: 'BookOpen', Icon: BookOpen },
  { name: 'Code2', Icon: Code2 },
  { name: 'Terminal', Icon: Terminal },
  { name: 'Braces', Icon: Braces },
  { name: 'Hash', Icon: Hash },
  { name: 'Music', Icon: Music },
  { name: 'Camera', Icon: Camera },
  { name: 'ImageIcon', Icon: ImageIcon },
  { name: 'Video', Icon: Video },
  { name: 'MessageCircle', Icon: MessageCircle },
  { name: 'Mail', Icon: Mail },
  { name: 'Send', Icon: Send },
  { name: 'AtSign', Icon: AtSign },
  { name: 'Folder', Icon: Folder },
  { name: 'Tag', Icon: Tag },
  { name: 'Archive', Icon: Archive },
  { name: 'Bookmark', Icon: Bookmark },
  { name: 'Star', Icon: Star },
  { name: 'Heart', Icon: Heart },
  { name: 'Briefcase', Icon: Briefcase },
  { name: 'Globe', Icon: Globe },
  { name: 'Zap', Icon: Zap },
  { name: 'Flame', Icon: Flame },
  { name: 'Coffee', Icon: Coffee },
  { name: 'Moon', Icon: Moon },
  { name: 'Rocket', Icon: Rocket },
  { name: 'Trophy', Icon: Trophy },
  { name: 'Layers', Icon: Layers },
  { name: 'Link2', Icon: Link2 },
];

const ICON_MAP = new Map(FEED_ICONS.map(({ name, Icon }) => [name, Icon]));
const LUCIDE_PREFIX = 'lucide:';

/** Returns the Lucide component if avatar encodes an icon (e.g. "lucide:Notebook"), else null */
export function parseLucideAvatar(avatar: string | null): LucideIcon | null {
  if (!avatar?.startsWith(LUCIDE_PREFIX)) return null;
  return ICON_MAP.get(avatar.slice(LUCIDE_PREFIX.length)) ?? null;
}

/** Encode a Lucide icon name into the avatar slot */
const lucideAvatar = (name: string) => `${LUCIDE_PREFIX}${name}`;

async function resizeAvatar(file: File): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      const ctx = c.getContext('2d')!;
      const s = Math.max(64 / img.width, 64 / img.height);
      const w = img.width * s; const h = img.height * s;
      ctx.drawImage(img, (64 - w) / 2, (64 - h) / 2, w, h);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.8));
    };
    img.src = url;
  });
}

// ─── Feed Icon ────────────────────────────────────────────────────────
// Active state is shown by the rail pill / the sheet row, not by a ring here.
const FeedIcon = ({ feed, active, size = 40 }: { feed: FeedData; active: boolean; size?: number }) => {
  const initials = feed.name.slice(0, 2).toUpperCase();
  const LIcon = parseLucideAvatar(feed.avatar);
  const isImageAvatar = feed.avatar && !feed.avatar.startsWith(LUCIDE_PREFIX);
  return (
    <div
      className="sn-feed-icon"
      data-active={active ? '1' : '0'}
      style={{
        width: `${size}px`, height: `${size}px`,
        borderRadius: active ? '14px' : '12px',
        background: isImageAvatar ? 'transparent' : (feed.color || 'var(--bg-aside)'),
        overflow: 'hidden',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        cursor: 'inherit', flexShrink: 0,
        transition: 'border-radius 0.15s ease',
      }}>
      {LIcon
        ? <LIcon size={18} strokeWidth={1.5} color="white" style={{ pointerEvents: 'none' }} />
        : feed.avatar
          ? <img src={feed.avatar} draggable={false} onError={(e) => (e.currentTarget.style.display = 'none')} style={{ width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none' }} />
          : <span style={{ color: 'white', fontWeight: 700, fontSize: '0.85rem', userSelect: 'none', pointerEvents: 'none' }}>{initials}</span>
      }
    </div>
  );
};

// Tasks due today or overdue in a feed. Overdue turns it red.
const DueBadge = ({ due }: { due: FeedDue | undefined }) => {
  const n = due ? due.today + due.overdue : 0;
  if (!n) return null;
  return (
    <span
      className="feed-due-badge"
      data-overdue={due!.overdue > 0 ? '1' : '0'}
      title={due!.overdue > 0 ? `Просрочено: ${due!.overdue}, на сегодня: ${due!.today}` : `На сегодня: ${due!.today}`}
    >
      {n > 9 ? '9+' : n}
    </span>
  );
};

// ECDH helpers for pubkey-based sharing live in ../sharing/pubkeyEnvelope.

// ─── Feeds Sidebar ────────────────────────────────────────────────────
export const FeedsSidebar = ({
  feeds,
  activeFeedId,
  onSelect,
  onCreateFeed,
  onUpdateFeed,
  onDeleteFeed,
  onImportSharedFeed,
  onShareFeed,
  onArchiveFeed,
  onExportFeedMD,
  variant = 'rail',
  loadDueCounts = true,
}: {
  /** 'rail' — the desktop icon column; 'sheet' — the list inside the mobile bottom sheet. */
  loadDueCounts?: boolean;
  variant?: 'rail' | 'sheet';
  feeds: FeedData[];
  activeFeedId: string | null;
  onSelect: (id: string) => void;
  onCreateFeed: (name: string, color: string, avatar: string | null) => void;
  onUpdateFeed: (id: string, name: string, color: string, avatar: string | null) => void;
  onDeleteFeed: (id: string, isShared: boolean) => void;
  onImportSharedFeed?: (payload: { flow_id: string; fek: string; name: string; relay?: string; role?: string; author_npub?: string; notes?: any[]; links?: any[] }) => void;
  onShareFeed?: (id: string) => Promise<{ notes: any[]; links: any[] } | null>;
  onArchiveFeed?: (id: string, archived: boolean) => void;
  onExportFeedMD?: (id: string, name: string) => void;
}) => {
  const { decryptFeedKey, nostrPubKey, nostrPrivKey } = useCrypto();
  const dueCounts = useFeedDueCounts(loadDueCounts);
  const [modal, setModal] = useState<'create' | 'share' | 'import' | FeedData | null>(null);
  const [modalName, setModalName] = useState('');
  const [modalColor, setModalColor] = useState('#3b82f6');
  // avatar holds either a data-URL (image), a "lucide:Name" string, or null
  const [modalAvatar, setModalAvatar] = useState<string | null>(null);
  const [sharePayload, setSharePayload] = useState<string>('');
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState('');
  const avatarRef = useRef<HTMLInputElement>(null);
  // Archive view toggle
  const [showArchive, setShowArchive] = useState(false);

  // ── Context menu ──────────────────────────────────────────────────────
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; feed: FeedData } | null>(null);

  const openCtxMenu = useCallback((e: React.MouseEvent, feed: FeedData) => {
    e.preventDefault();
    e.stopPropagation();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const menuW = 190;
    const menuH = 220;
    const x = Math.min(e.clientX, vw - menuW - 8);
    const y = Math.min(e.clientY, vh - menuH - 8);
    setCtxMenu({ x, y, feed });
  }, []);

  const closeCtxMenu = useCallback(() => setCtxMenu(null), []);

  useEffect(() => {
    if (!ctxMenu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeCtxMenu(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ctxMenu, closeCtxMenu]);

  // ── Drag-to-reorder state (order stored in localStorage, no DB needed) ──
  const [feedOrder, setFeedOrder] = useState<string[]>(loadFeedOrder);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [dragAbove, setDragAbove] = useState(false);

  // When feeds list changes (new feed added/deleted), persist full id list.
  useEffect(() => {
    if (!feeds.length) return;
    const order = loadFeedOrder();
    const known = new Set(order);
    const newIds = feeds.map(f => f.id).filter(id => !known.has(id));
    if (newIds.length > 0) {
      const updated = [...order, ...newIds];
      saveFeedOrder(updated);
      setFeedOrder(updated);
    }
  }, [feeds]);

  const commitReorder = useCallback((dragId: string, targetId: string, above: boolean, visibleFeeds: FeedData[]) => {
    if (dragId === targetId) return;
    const ids = visibleFeeds.map(f => f.id);
    const from = ids.indexOf(dragId);
    const to   = ids.indexOf(targetId);
    if (from === -1 || to === -1) return;
    const next = [...ids];
    next.splice(from, 1);
    const insertAt = above ? (to > from ? to - 1 : to) : (to > from ? to : to + 1);
    next.splice(Math.max(0, insertAt), 0, dragId);
    saveFeedOrder(next);
    setFeedOrder(next);
  }, []);

  const handleFeedDragStart = useCallback((e: React.DragEvent, id: string) => {
    e.dataTransfer.effectAllowed = 'move';
    setDraggedId(id);
  }, []);

  const handleFeedDragOver = useCallback((e: React.DragEvent, id: string) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setDragOverId(id);
    setDragAbove(e.clientY < rect.top + rect.height / 2);
  }, []);

  const handleFeedDragEnd = useCallback(() => {
    setDraggedId(null);
    setDragOverId(null);
  }, []);

  const handleFeedDrop = useCallback((e: React.DragEvent, targetId: string, visibleFeeds: FeedData[]) => {
    e.preventDefault();
    if (draggedId) commitReorder(draggedId, targetId, dragAbove, visibleFeeds);
    setDraggedId(null);
    setDragOverId(null);
  }, [draggedId, dragAbove, commitReorder]);

  // ── Mobile touch-drag ─────────────────────────────────────────────
  const touchDragId = useRef<string | null>(null);

  const handleFeedTouchStart = useCallback((e: React.TouchEvent, id: string) => {
    const timer = setTimeout(() => {
      touchDragId.current = id;
      setDraggedId(id);
      if (navigator.vibrate) navigator.vibrate(30);
    }, 450);
    (e.currentTarget as HTMLElement).dataset.pressTimer = String(timer);
  }, []);

  const handleFeedTouchMove = useCallback((e: React.TouchEvent) => {
    const timerStr = (e.currentTarget as HTMLElement).dataset.pressTimer;
    if (timerStr) clearTimeout(Number(timerStr));
    if (!touchDragId.current) return;
    e.preventDefault();
    const touch = e.touches[0];
    const el = document.elementFromPoint(touch.clientX, touch.clientY);
    const feedItem = el?.closest('[data-feed-id]') as HTMLElement | null;
    if (feedItem) {
      const tid = feedItem.dataset.feedId!;
      const rect = feedItem.getBoundingClientRect();
      setDragOverId(tid);
      setDragAbove(touch.clientY < rect.top + rect.height / 2);
    }
  }, []);

  const handleFeedTouchEnd = useCallback((e: React.TouchEvent, visibleFeeds: FeedData[]) => {
    const timerStr = (e.currentTarget as HTMLElement).dataset.pressTimer;
    if (timerStr) clearTimeout(Number(timerStr));
    const dragId = touchDragId.current;
    touchDragId.current = null;
    if (dragId && dragOverId) commitReorder(dragId, dragOverId, dragAbove, visibleFeeds);
    setDraggedId(null);
    setDragOverId(null);
  }, [dragOverId, dragAbove, commitReorder]);
  // Pubkey sharing state
  const [recipientPubkey, setRecipientPubkey] = useState('');
  const [encryptedPayload, setEncryptedPayload] = useState('');
  const [pubkeyError, setPubkeyError] = useState('');
  const [shareRole, setShareRole] = useState<'reader' | 'participant' | 'admin'>('participant');
  const [shareFeedId, setShareFeedId] = useState<string | null>(null);
  const [shareSnapshot, setShareSnapshot] = useState<{ notes: any[]; links: any[] } | null>(null);

  // Derive shareable invite URL from the plain payload (lean — no notes/links snapshot).
  const shareLink = useMemo(() => {
    if (!sharePayload || sharePayload.startsWith('Загружаю') || sharePayload.startsWith('Ошибка')) return '';
    try {
      const data = JSON.parse(sharePayload);
      if (!data.flow_id || !data.fek || !data.name) return '';
      return encodeInviteLink(data, typeof window !== 'undefined' ? window.location.origin : '');
    } catch { return ''; }
  }, [sharePayload]);

  const openCreate = () => {
    setModalName(''); setModalColor(randomColor()); setModalAvatar(null); setModal('create');
  };
  const openEdit = (feed: FeedData) => {
    setModalName(feed.name); setModalColor(feed.color); setModalAvatar(feed.avatar); setModal(feed);
  };

  const handleSave = async () => {
    if (!modalName.trim()) return;

    let trimmed = modalName.trim();
    // Handle paste of invite URL
    if (trimmed.includes('#i=') || trimmed.startsWith('#i=') || trimmed.startsWith('i=')) {
      const decoded = decodeInviteLink(trimmed);
      if (decoded) {
        onImportSharedFeed?.(decoded);
        setModal(null);
        return;
      }
    }
    // Handle paste of encrypted invite payload
    if (isPubkeyEnvelope(trimmed)) {
      try {
        trimmed = decryptPayloadForMe(trimmed, nostrPrivKey);
      } catch (err) {
        console.warn('[invite] decrypt failed', err);
        showToast('Не удалось расшифровать приглашение. Возможно, оно адресовано другому npub.', 'error');
        return;
      }
    }
    if (trimmed.startsWith('{') && trimmed.includes('"flow_id"')) {
      try {
        const data = JSON.parse(trimmed);
        if (data.flow_id && data.fek) {
          onImportSharedFeed?.(data);
          setModal(null);
          return;
        }
      } catch { /* ignore */ }
    }

    if (modal === 'create') {
      onCreateFeed(trimmed, modalColor, modalAvatar);
    } else if (modal && typeof modal === 'object') {
      await onUpdateFeed(modal.id, trimmed, modalColor, modalAvatar);
    }
    setModal(null);
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const dataUrl = await resizeAvatar(file);
    setModalAvatar(dataUrl);
    e.target.value = '';
  };

  const buildSharePayload = (feed: FeedData, role: 'reader' | 'participant' | 'admin', snapshot?: { notes: any[]; links: any[] } | null) => {
    const fekHex = decryptFeedKey(feed.encryption_key!);
    const payload: InvitePayload = {
      flow_id: feed.id,
      fek: fekHex,
      name: feed.name,
      author_npub: nostrPubKey,
      role,
    };
    // Sign with the sender's Nostr private key — defends against a MITM
    // swapping the FEK while keeping author_npub intact (THREAT_MODEL §S5).
    signInvitePayload(payload, nostrPrivKey);
    return JSON.stringify({
      ...payload,
      ...(snapshot?.notes?.length ? { notes: snapshot.notes } : {}),
      ...(snapshot?.links?.length ? { links: snapshot.links } : {}),
    }, null, 2);
  };

  const openShare = async (feed: FeedData) => {
    if (!feed.encryption_key) return;
    try {
      setShareFeedId(feed.id);
      setRecipientPubkey('');
      setEncryptedPayload('');
      setPubkeyError('');
      setShareSnapshot(null);
      setSharePayload('Загружаю...');
      setModal('share');

      // onShareFeed marks the feed as shared AND returns a notes snapshot
      const snapshot = onShareFeed ? await onShareFeed(feed.id) : null;
      setShareSnapshot(snapshot);
      setSharePayload(buildSharePayload(feed, shareRole, snapshot));
    } catch (e) {
      console.error('[share] Failed to generate share payload:', e);
      setSharePayload('Ошибка при генерации payload');
    }
  };

  const handleEncryptForPubkey = useCallback(() => {
    const hex = recipientPubkey.trim().replace(/^npub/, '');
    if (!/^[0-9a-f]{64}$/i.test(hex)) {
      setPubkeyError('Введите 64-символьный hex-ключ получателя (npub без префикса)');
      return;
    }
    try {
      const encrypted = encryptPayloadForPubkey(sharePayload, hex.toLowerCase(), nostrPrivKey);
      setEncryptedPayload(encrypted);
      setPubkeyError('');
    } catch (e) {
      setPubkeyError('Ошибка шифрования: ' + String(e));
    }
  }, [recipientPubkey, sharePayload, nostrPrivKey]);

  // Regenerate share payload when role changes (while share modal is open)
  const handleRoleChange = useCallback((newRole: 'reader' | 'participant' | 'admin') => {
    setShareRole(newRole);
    setEncryptedPayload('');
    // Rebuild payload with new role — find the feed from shareFeedId
    if (!shareFeedId) return;
    const feed = feeds.find(f => f.id === shareFeedId);
    if (!feed?.encryption_key) return;
    try { setSharePayload(buildSharePayload(feed, newRole, shareSnapshot)); } catch { /* ignore */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shareFeedId, feeds, shareSnapshot]);

  const handleImportSubmit = () => {
    setImportError('');
    let text = importText.trim();

    // Handle invite URL / bare fragment
    if (text.includes('#i=') || text.startsWith('#i=') || text.startsWith('i=')) {
      const decoded = decodeInviteLink(text);
      if (decoded) {
        onImportSharedFeed?.(decoded);
        setModal(null);
        setImportText('');
        return;
      }
    }

    // Handle pubkey-encrypted payload
    if (isPubkeyEnvelope(text)) {
      try {
        text = decryptPayloadForMe(text, nostrPrivKey);
      } catch {
        setImportError('Не удалось расшифровать: убедитесь, что payload зашифрован для вашего pubkey');
        return;
      }
    }

    try {
      const data = JSON.parse(text);
      if (!data.flow_id || !data.fek) {
        setImportError('Invalid payload: missing flow_id or fek');
        return;
      }
      onImportSharedFeed?.(data);
      setModal(null);
      setImportText('');
    } catch {
      setImportError('Invalid JSON');
    }
  };

  const swatch = (color: string) => (
    <div
      key={color}
      onClick={() => setModalColor(color)}
      style={{
        width: '24px', height: '24px', borderRadius: '50%', background: color, cursor: 'pointer',
        border: color === modalColor && !parseLucideAvatar(modalAvatar) ? '2px solid white' : '2px solid transparent',
        transition: '0.1s',
      }}
    />
  );

  // Derived state from modalAvatar
  const selectedIcon = parseLucideAvatar(modalAvatar) ? modalAvatar!.slice(LUCIDE_PREFIX.length) : null;
  const isImageAvatar = modalAvatar && !modalAvatar.startsWith(LUCIDE_PREFIX);
  const ModalPreviewIcon = selectedIcon ? ICON_MAP.get(selectedIcon) : null;

  const rawFeeds = feeds.filter(f => showArchive ? f.is_archived : !f.is_archived);
  const visibleFeeds = showArchive ? rawFeeds : applyOrder(rawFeeds, feedOrder);

  // Select / reorder / context-menu wiring shared by rail items and sheet rows.
  const itemHandlers = (feed: FeedData) => ({
    draggable: !showArchive,
    onDragStart: (e: React.DragEvent) => handleFeedDragStart(e, feed.id),
    onDragOver: (e: React.DragEvent) => handleFeedDragOver(e, feed.id),
    onDragLeave: () => setDragOverId(null),
    onDragEnd: handleFeedDragEnd,
    onDrop: (e: React.DragEvent) => handleFeedDrop(e, feed.id, visibleFeeds),
    onTouchStart: (e: React.TouchEvent) => handleFeedTouchStart(e, feed.id),
    onTouchMove: handleFeedTouchMove,
    onTouchEnd: (e: React.TouchEvent) => handleFeedTouchEnd(e, visibleFeeds),
    onClick: () => { if (!draggedId) onSelect(feed.id); },
    onContextMenu: (e: React.MouseEvent) => openCtxMenu(e, feed),
  });

  const archiveIcon = (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="21 8 21 21 3 21 3 8"/>
      <rect x="1" y="3" width="22" height="5"/>
      <line x1="10" y1="12" x2="14" y2="12"/>
    </svg>
  );
  const plusIcon = (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M12 5v14M5 12h14"/></svg>
  );

  const rail = (
    <div className="feeds-sidebar" style={{
      width: '56px', flexShrink: 0,
      display: 'flex', flexDirection: 'column', alignItems: 'center',
      paddingTop: '14px', paddingBottom: '14px', gap: '4px',
      borderRight: '1px solid var(--line)',
      background: 'var(--sidebar-bg)',
      overflowY: 'auto',
      overflowX: 'hidden',
    }}>
      {/* Logo */}
      <img src="/icons/icon-192.svg" alt="Sheafy" style={{ width: '28px', height: '28px', borderRadius: '6px', objectFit: 'cover', marginBottom: '12px', flexShrink: 0 }} />
      <div className="feed-logo-sep" style={{ width: '28px', height: '1.5px', background: 'var(--line)', marginBottom: '16px' }} />

      {visibleFeeds.map(feed => {
        const active = feed.id === activeFeedId;
        const isOver = dragOverId === feed.id;
        return (
          <div
            key={feed.id}
            data-feed-id={feed.id}
            data-active={active ? '1' : '0'}
            className="feed-item"
            {...itemHandlers(feed)}
            style={{
              padding: '6px 0', position: 'relative',
              opacity: draggedId === feed.id ? 0.35 : 1,
              transition: 'opacity 0.15s',
              cursor: showArchive ? 'pointer' : (draggedId === feed.id ? 'grabbing' : 'grab'),
              userSelect: 'none',
              // Drop indicator line above or below
              ...(isOver && dragAbove  ? { borderTop:    '2px solid var(--accent)', paddingTop:    '4px' } : {}),
              ...(isOver && !dragAbove ? { borderBottom: '2px solid var(--accent)', paddingBottom: '4px' } : {}),
            }}
          >
            <span className="feed-rail-pill" aria-hidden />
            <div style={{ display: 'flex', flexShrink: 0, position: 'relative' }}>
              <FeedIcon feed={feed} active={active} />
              {!showArchive && <DueBadge due={dueCounts.get(feed.id)} />}
            </div>
            <div className="feed-tooltip">
              {showArchive ? `[архив] ${feed.name}` : feed.name}
            </div>
          </div>
        );
      })}

      {/* Add feed */}
      <div className="feed-item" style={{ marginTop: '8px', padding: '6px 0' }}>
        <button className="feed-rail-btn" onClick={openCreate} aria-label="Новый поток">{plusIcon}</button>
        <div className="feed-tooltip">Новый поток</div>
      </div>

      {/* Import shared flow — hidden while SHARING_ENABLED is off. */}
      {SHARING_ENABLED && <div className="feed-item" style={{ padding: '6px 0' }}>
        <button
          className="feed-rail-btn"
          onClick={() => { setImportText(''); setImportError(''); setModal('import'); }}
          aria-label="Import shared flow"
        >&#x21E9;</button>
        <div className="feed-tooltip">Import Flow</div>
      </div>}

      {/* Archive toggle */}
      <div className="feed-item" style={{ padding: '6px 0', marginTop: 'auto' }}>
        <button
          className="feed-rail-btn"
          data-on={showArchive ? '1' : '0'}
          onClick={() => setShowArchive(v => !v)}
          aria-label={showArchive ? 'Назад к потокам' : 'Архив'}
        >{archiveIcon}</button>
        <div className="feed-tooltip">{showArchive ? 'Назад к потокам' : 'Архив'}</div>
      </div>
    </div>
  );

  const sheet = (
    <div className="feeds-sheet-list">
      {showArchive && <div className="feeds-sheet-section">Архив</div>}
      {visibleFeeds.map(feed => {
        const active = feed.id === activeFeedId;
        const isOver = dragOverId === feed.id;
        return (
          <div
            key={feed.id}
            data-feed-id={feed.id}
            data-active={active ? '1' : '0'}
            className="feeds-sheet-row"
            {...itemHandlers(feed)}
            style={{
              opacity: draggedId === feed.id ? 0.35 : 1,
              ...(isOver ? { boxShadow: `inset 0 ${dragAbove ? '2px' : '-2px'} 0 var(--accent)` } : {}),
            }}
          >
            <FeedIcon feed={feed} active={false} size={36} />
            <span className="feeds-sheet-name">{feed.name}</span>
            {!showArchive && <DueBadge due={dueCounts.get(feed.id)} />}
            {active && (
              <svg className="feeds-sheet-check" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-label="Открыт"><polyline points="20 6 9 17 4 12"/></svg>
            )}
            <button
              className="feeds-sheet-more"
              aria-label={`Действия: ${feed.name}`}
              onTouchStart={e => e.stopPropagation()}
              onClick={e => openCtxMenu(e, feed)}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>
            </button>
          </div>
        );
      })}
      {showArchive && visibleFeeds.length === 0 && <div className="feeds-sheet-empty">В архиве пусто</div>}

      {!showArchive && (
        <button className="feeds-sheet-add" onClick={openCreate}>
          <span className="feeds-sheet-add-icon">{plusIcon}</span>
          Новый поток
        </button>
      )}
      {SHARING_ENABLED && !showArchive && (
        <button className="feeds-sheet-add" onClick={() => { setImportText(''); setImportError(''); setModal('import'); }}>
          <span className="feeds-sheet-add-icon">&#x21E9;</span>
          Import Flow
        </button>
      )}

      <button className="feeds-sheet-archive" onClick={() => setShowArchive(v => !v)}>
        {showArchive ? '← Назад к потокам' : <>{archiveIcon} Архив</>}
      </button>
    </div>
  );

  return (
    <>
      {variant === 'sheet' ? sheet : rail}

      {/* Context menu — rendered via portal (className required for extension blocker + CSS) */}
      {ctxMenu && createPortal((
        <div className="sn-portal-feed-ctx">
          {/* Transparent overlay — catches click/contextmenu outside menu */}
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 2999 }}
            onClick={closeCtxMenu}
            onContextMenu={e => { e.preventDefault(); closeCtxMenu(); }}
          />
          <div
            onClick={e => e.stopPropagation()}
            onContextMenu={e => e.stopPropagation()}
            style={{
              position: 'fixed',
              left: ctxMenu.x, top: ctxMenu.y,
              zIndex: 3000,
            background: 'var(--bg)',
            border: '1px solid var(--line-strong)',
            borderRadius: 'var(--radius-lg)',
            boxShadow: 'var(--shadow-lg)',
            padding: '4px',
            minWidth: '180px',
            display: 'flex', flexDirection: 'column', gap: '1px',
          }}
        >
          {/* Feed name header */}
          <div style={{ padding: '6px 10px 8px', fontSize: '0.72rem', color: 'var(--text-faint)', fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', borderBottom: '1px solid var(--line)', marginBottom: '3px' }}>
            {ctxMenu.feed.name}
          </div>

          {[
            {
              label: 'Настройки',
              icon: <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.39a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/></svg>,
              action: () => { openEdit(ctxMenu.feed); closeCtxMenu(); },
            },
            ...(SHARING_ENABLED && ctxMenu.feed.encryption_key ? [{
              label: 'Поделиться',
              icon: <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>,
              action: () => { openShare(ctxMenu.feed); closeCtxMenu(); },
            }] : []),
            ...(onExportFeedMD ? [{
              label: 'Экспорт MD',
              icon: <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>,
              action: () => { onExportFeedMD(ctxMenu.feed.id, ctxMenu.feed.name); closeCtxMenu(); },
            }] : []),
            ...(onArchiveFeed ? [{
              label: ctxMenu.feed.is_archived ? 'Из архива' : 'Архивировать',
              icon: <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="10" y1="12" x2="14" y2="12"/></svg>,
              action: () => { onArchiveFeed(ctxMenu.feed.id, !ctxMenu.feed.is_archived); closeCtxMenu(); },
            }] : []),
          ].map(item => (
            <button key={item.label} onClick={item.action} style={{
              display: 'flex', alignItems: 'center', gap: '9px',
              padding: '7px 10px', borderRadius: '6px',
              background: 'none', border: 'none', cursor: 'pointer',
              color: 'var(--text-sub)', fontSize: '0.82rem',
              textAlign: 'left', width: '100%',
              transition: 'background 0.1s, color 0.1s',
            }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = 'var(--bg-hover)'; (e.currentTarget as HTMLElement).style.color = 'var(--text)'; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = 'none'; (e.currentTarget as HTMLElement).style.color = 'var(--text-sub)'; }}
            >
              {item.icon}
              {item.label}
            </button>
          ))}

          {/* Destructive */}
          <div style={{ height: '1px', background: 'var(--line)', margin: '3px 6px' }} />
          <button
            onClick={() => { onDeleteFeed(ctxMenu.feed.id, !!ctxMenu.feed.encryption_key); closeCtxMenu(); }}
            style={{
              display: 'flex', alignItems: 'center', gap: '9px',
              padding: '7px 10px', borderRadius: '6px',
              background: 'none', border: 'none', cursor: 'pointer',
              color: 'var(--text-faint)', fontSize: '0.82rem',
              textAlign: 'left', width: '100%',
              transition: 'background 0.1s, color 0.1s',
            }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = 'rgba(220,60,60,0.1)'; (e.currentTarget as HTMLElement).style.color = '#e05555'; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = 'none'; (e.currentTarget as HTMLElement).style.color = 'var(--text-faint)'; }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
            Удалить
          </button>
        </div>
        </div>
      ), document.body)}

      {/* Share modal */}
      {modal === 'share' && createPortal((
        <div
          className="sn-portal-feed-share"
          onClick={() => setModal(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 2000, background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', paddingTop: 'env(safe-area-inset-top, 0px)', paddingBottom: 'env(safe-area-inset-bottom, 0px)', paddingLeft: 'env(safe-area-inset-left, 0px)', paddingRight: 'env(safe-area-inset-right, 0px)' }}
        >
          <div
            data-modal-panel
            onClick={e => e.stopPropagation()}
            style={{
              background: 'var(--bg)', border: '1px solid var(--line)',
              borderRadius: 'var(--radius-lg)', padding: '24px', width: '400px',
              display: 'flex', flexDirection: 'column', gap: '14px',
              boxShadow: 'var(--shadow-md)',
              boxSizing: 'border-box',
            }}
          >
            <div style={{ fontSize: '0.95rem', fontWeight: 600, color: 'var(--text)' }}>Поделиться потоком</div>

            {/* Role picker */}
            <div>
              <div style={{ fontSize: '0.65rem', fontWeight: 600, color: 'var(--text-faint)', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: '8px' }}>Права доступа</div>
              <div style={{ display: 'flex', gap: '6px' }}>
                {(['reader', 'participant', 'admin'] as const).map(r => {
                  const labels = { reader: 'Читатель', participant: 'Участник', admin: 'Админ' };
                  const descs = { reader: 'только чтение', participant: 'читать + писать свои', admin: 'полный доступ' };
                  const active = shareRole === r;
                  return (
                    <button key={r} onClick={() => handleRoleChange(r)} style={{
                      flex: 1, border: active ? '1.5px solid var(--text)' : '1px solid var(--line)',
                      background: active ? 'var(--bg-hover)' : 'transparent',
                      borderRadius: 'var(--radius)', padding: '6px 4px', cursor: 'pointer',
                      color: active ? 'var(--text)' : 'var(--text-faint)', fontFamily: 'var(--font-body)',
                      display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px',
                    }}>
                      <span style={{ fontSize: '0.78rem', fontWeight: 600 }}>{labels[r]}</span>
                      <span style={{ fontSize: '0.62rem', opacity: 0.7 }}>{descs[r]}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <p style={{ fontSize: '0.78rem', color: 'var(--text-sub)', margin: 0, lineHeight: 1.5 }}>
              Скопируй payload или зашифруй для конкретного npub — только получатель сможет его импортировать.
            </p>

            {/* QR + shareable link */}
            {shareLink && (
              <>
                <div style={{ fontSize: '0.65rem', fontWeight: 600, color: 'var(--text-faint)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>QR-код / ссылка</div>
                <div style={{ display: 'flex', gap: '14px', alignItems: 'center' }}>
                  <QRCodeCanvas text={shareLink} size={140} />
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 }}>
                    <p style={{ fontSize: '0.72rem', color: 'var(--text-sub)', margin: 0, lineHeight: 1.4 }}>
                      Отсканируйте QR или поделитесь ссылкой — получатель автоматически импортирует поток.
                    </p>
                    <input
                      readOnly
                      value={shareLink}
                      onClick={e => (e.target as HTMLInputElement).select()}
                      style={{
                        width: '100%', background: 'var(--bg-hover)', border: '1px solid var(--line)',
                        borderRadius: 'var(--radius)', color: 'var(--text)',
                        fontSize: '0.7rem', fontFamily: 'var(--font-mono)',
                        padding: '6px 8px', outline: 'none', boxSizing: 'border-box',
                      }}
                    />
                    <button
                      onClick={() => { navigator.clipboard.writeText(shareLink); showToast('Ссылка скопирована', 'success'); }}
                      style={{ alignSelf: 'flex-start', background: 'var(--text)', border: 'none', color: 'var(--bg)', borderRadius: 'var(--radius)', padding: '5px 14px', cursor: 'pointer', fontWeight: 700, fontSize: '0.78rem', fontFamily: 'var(--font-body)' }}
                    >Копировать ссылку</button>
                  </div>
                </div>
                <div style={{ height: '1px', background: 'var(--line)' }} />
              </>
            )}

            {/* Plain payload */}
            <div style={{ fontSize: '0.65rem', fontWeight: 600, color: 'var(--text-faint)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>Открытый payload</div>
            <textarea
              readOnly
              value={sharePayload}
              onClick={e => (e.target as HTMLTextAreaElement).select()}
              style={{
                width: '100%', minHeight: '100px', resize: 'vertical',
                background: 'var(--bg-hover)', border: '1px solid var(--line)',
                borderRadius: 'var(--radius)', color: 'var(--text)',
                fontSize: '0.75rem', fontFamily: 'var(--font-mono)',
                padding: '10px', outline: 'none', boxSizing: 'border-box',
              }}
            />
            <button
              onClick={() => { navigator.clipboard.writeText(sharePayload); showToast('Payload скопирован', 'success'); }}
              style={{ alignSelf: 'flex-start', background: 'var(--text)', border: 'none', color: 'var(--bg)', borderRadius: 'var(--radius)', padding: '5px 14px', cursor: 'pointer', fontWeight: 700, fontSize: '0.78rem', fontFamily: 'var(--font-body)' }}
            >Копировать</button>

            {/* Divider */}
            <div style={{ height: '1px', background: 'var(--line)' }} />

            {/* Pubkey encryption */}
            <div style={{ fontSize: '0.65rem', fontWeight: 600, color: 'var(--text-faint)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>Зашифровать для npub</div>
            <div style={{ display: 'flex', gap: '6px' }}>
              <input
                type="text"
                placeholder="64-символьный hex pubkey получателя"
                value={recipientPubkey}
                onChange={e => { setRecipientPubkey(e.target.value); setEncryptedPayload(''); setPubkeyError(''); }}
                style={{ flex: 1, background: 'var(--bg-hover)', border: '1px solid var(--line)', borderRadius: 'var(--radius)', color: 'var(--text)', fontSize: '0.75rem', fontFamily: 'var(--font-mono)', padding: '6px 10px', outline: 'none', boxSizing: 'border-box' }}
              />
              <button
                onClick={handleEncryptForPubkey}
                disabled={!recipientPubkey.trim()}
                style={{ background: 'var(--text)', border: 'none', color: 'var(--bg)', borderRadius: 'var(--radius)', padding: '6px 12px', cursor: 'pointer', fontWeight: 700, fontSize: '0.78rem', fontFamily: 'var(--font-body)', opacity: recipientPubkey.trim() ? 1 : 0.4 }}
              >Encrypt</button>
            </div>
            {pubkeyError && <div style={{ fontSize: '0.75rem', color: '#f87171' }}>{pubkeyError}</div>}
            {encryptedPayload && (
              <>
                <textarea
                  readOnly
                  value={encryptedPayload}
                  onClick={e => (e.target as HTMLTextAreaElement).select()}
                  style={{
                    width: '100%', minHeight: '80px', resize: 'vertical',
                    background: 'var(--bg-hover)', border: '1px solid var(--line)',
                    borderRadius: 'var(--radius)', color: 'var(--text)',
                    fontSize: '0.7rem', fontFamily: 'var(--font-mono)',
                    padding: '10px', outline: 'none', boxSizing: 'border-box',
                  }}
                />
                <button
                  onClick={() => { navigator.clipboard.writeText(encryptedPayload); showToast('Зашифрованный payload скопирован', 'success'); }}
                  style={{ alignSelf: 'flex-start', background: 'var(--text)', border: 'none', color: 'var(--bg)', borderRadius: 'var(--radius)', padding: '5px 14px', cursor: 'pointer', fontWeight: 700, fontSize: '0.78rem', fontFamily: 'var(--font-body)' }}
                >Копировать encrypted</button>
              </>
            )}

            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
              <button onClick={() => setModal(null)} style={{ background: 'transparent', border: '1px solid var(--line)', color: 'var(--text-sub)', borderRadius: 'var(--radius)', padding: '6px 14px', cursor: 'pointer', fontSize: '0.82rem', fontFamily: 'var(--font-body)' }}>Закрыть</button>
            </div>
          </div>
        </div>
      ), document.body)}

      {/* Import modal */}
      {modal === 'import' && createPortal((
        <div
          className="sn-portal-feed-import"
          onClick={() => setModal(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 2000, background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', paddingTop: 'env(safe-area-inset-top, 0px)', paddingBottom: 'env(safe-area-inset-bottom, 0px)', paddingLeft: 'env(safe-area-inset-left, 0px)', paddingRight: 'env(safe-area-inset-right, 0px)' }}
        >
          <div
            data-modal-panel
            onClick={e => e.stopPropagation()}
            style={{
              background: 'var(--bg)', border: '1px solid var(--line)',
              borderRadius: 'var(--radius-lg)', padding: '24px', width: '400px',
              display: 'flex', flexDirection: 'column', gap: '14px',
              boxShadow: 'var(--shadow-md)',
              boxSizing: 'border-box',
            }}
          >
            <div style={{ fontSize: '0.95rem', fontWeight: 600, color: 'var(--text)' }}>Import Shared Flow</div>
            <p style={{ fontSize: '0.8rem', color: 'var(--text-sub)', margin: 0, lineHeight: 1.5 }}>
              Paste the invite payload you received from another user.
            </p>
            <textarea
              value={importText}
              onChange={e => setImportText(e.target.value)}
              placeholder='{"flow_id": "...", "fek": "...", "name": "..."}'
              style={{
                width: '100%', minHeight: '120px', resize: 'vertical',
                background: 'var(--bg-hover)', border: '1px solid var(--line)',
                borderRadius: 'var(--radius)', color: 'var(--text)',
                fontSize: '0.75rem', fontFamily: 'var(--font-mono)',
                padding: '10px', outline: 'none', boxSizing: 'border-box',
              }}
            />
            {importError && <div style={{ fontSize: '0.78rem', color: '#f87171' }}>{importError}</div>}
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
              <button onClick={() => setModal(null)} style={{ background: 'transparent', border: '1px solid var(--line)', color: 'var(--text-sub)', borderRadius: 'var(--radius)', padding: '6px 14px', cursor: 'pointer', fontSize: '0.82rem', fontFamily: 'var(--font-body)' }}>Cancel</button>
              <button
                onClick={handleImportSubmit}
                disabled={!importText.trim()}
                style={{ background: 'var(--text)', border: 'none', color: 'var(--bg)', borderRadius: 'var(--radius)', padding: '6px 16px', cursor: 'pointer', fontWeight: 700, fontSize: '0.82rem', fontFamily: 'var(--font-body)', opacity: importText.trim() ? 1 : 0.5 }}
              >Import</button>
            </div>
          </div>
        </div>
      ), document.body)}

      {/* Create/Edit modal */}
      {modal && modal !== 'share' && modal !== 'import' && createPortal((
        <div
          className="sn-portal-feed-edit"
          onClick={() => setModal(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 2000, background: 'rgba(0,0,0,0.4)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', paddingTop: 'env(safe-area-inset-top, 0px)', paddingBottom: 'env(safe-area-inset-bottom, 0px)', paddingLeft: 'env(safe-area-inset-left, 0px)', paddingRight: 'env(safe-area-inset-right, 0px)' }}
        >
          <div
            data-modal-panel
            onClick={e => e.stopPropagation()}
            style={{
              background: 'var(--bg)', border: '1px solid var(--line)',
              borderRadius: '12px', padding: '28px 28px 24px',
              width: '420px', display: 'flex', flexDirection: 'column', gap: '0',
              boxShadow: '0 8px 32px rgba(0,0,0,0.12)',
              boxSizing: 'border-box',
            }}
          >
            {/* Header */}
            <div style={{ fontSize: '0.7rem', fontWeight: 600, color: 'var(--accent)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '20px' }}>
              {modal === 'create' ? 'Новый поток' : 'Редактировать поток'}
            </div>

            {/* Avatar preview + Name */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px', marginBottom: '20px' }}>
              <div
                onClick={() => avatarRef.current?.click()}
                title="Загрузить аватар"
                style={{
                  width: '48px', height: '48px', borderRadius: '12px', flexShrink: 0,
                  background: isImageAvatar ? 'transparent' : modalColor,
                  overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center',
                  cursor: 'pointer', position: 'relative',
                  border: '1px solid var(--line)',
                }}
              >
                {isImageAvatar
                  ? <img src={modalAvatar!} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  : ModalPreviewIcon
                    ? <ModalPreviewIcon size={22} strokeWidth={1.5} color="white" />
                    : <span style={{ color: 'white', fontWeight: 700, fontSize: '1rem', userSelect: 'none' }}>{(modalName || '?').slice(0, 2).toUpperCase()}</span>
                }
                <div
                  style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: 0, transition: '0.15s', fontSize: '1rem' }}
                  onMouseEnter={e => (e.currentTarget as HTMLElement).style.opacity = '1'}
                  onMouseLeave={e => (e.currentTarget as HTMLElement).style.opacity = '0'}
                >📷</div>
              </div>
              <input
                type="text"
                value={modalName}
                onChange={e => setModalName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') handleSave(); }}
                placeholder="Название"
                autoFocus
                style={{
                  flex: 1, background: 'var(--bg-hover)',
                  border: '1px solid var(--line)', borderRadius: '8px',
                  color: 'var(--text)', fontSize: '0.9rem', fontWeight: 500,
                  padding: '9px 12px', outline: 'none',
                  fontFamily: 'var(--font-body)',
                  transition: 'border-color 0.12s',
                }}
                onFocus={e => (e.currentTarget.style.borderColor = 'var(--line-strong)')}
                onBlur={e => (e.currentTarget.style.borderColor = 'var(--line)')}
              />
            </div>

            <input ref={avatarRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleAvatarUpload} />

            {/* Color swatches */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(8, 24px)', gap: '8px', marginBottom: '16px' }}>
              {FEED_COLORS.map(swatch)}
              {isImageAvatar && (
                <div
                  onClick={() => setModalAvatar(null)}
                  title="Убрать аватар"
                  style={{ width: '24px', height: '24px', borderRadius: '50%', border: '1px solid var(--line)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-faint)' }}
                ><IconX size={11} /></div>
              )}
            </div>

            {/* Icon picker */}
            <div style={{ marginBottom: '20px' }}>
              <div style={{ fontSize: '0.65rem', fontWeight: 600, color: 'var(--text-sub)', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: '8px' }}>
                Иконка
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(8, 32px)', gap: '4px' }}>
                {/* Clear / initials option */}
                <div
                  onClick={() => setModalAvatar(null)}
                  title="Без иконки"
                  style={{
                    width: '32px', height: '32px', borderRadius: '6px',
                    border: !modalAvatar ? '1.5px solid var(--text)' : '1px solid var(--line)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    cursor: 'pointer', color: 'var(--text-sub)', fontSize: '0.6rem',
                    background: !modalAvatar ? 'var(--bg-hover)' : 'transparent',
                    transition: '0.1s',
                  }}
                >Аб</div>
                {FEED_ICONS.map(({ name, Icon }) => (
                  <div
                    key={name}
                    onClick={() => setModalAvatar(lucideAvatar(name))}
                    title={name}
                    style={{
                      width: '32px', height: '32px', borderRadius: '6px',
                      border: selectedIcon === name ? '1.5px solid var(--text)' : '1px solid var(--line)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      cursor: 'pointer',
                      background: selectedIcon === name ? 'var(--bg-hover)' : 'transparent',
                      color: selectedIcon === name ? 'var(--text)' : 'var(--text-sub)',
                      transition: '0.1s',
                    }}
                    onMouseEnter={e => { if (selectedIcon !== name) { (e.currentTarget as HTMLElement).style.background = 'var(--bg-hover)'; (e.currentTarget as HTMLElement).style.color = 'var(--text)'; } }}
                    onMouseLeave={e => { if (selectedIcon !== name) { (e.currentTarget as HTMLElement).style.background = 'transparent'; (e.currentTarget as HTMLElement).style.color = 'var(--text-sub)'; } }}
                  >
                    <Icon size={15} strokeWidth={1.5} />
                  </div>
                ))}
              </div>
            </div>

            {/* Divider */}
            <div style={{ height: '1px', background: 'var(--line)', margin: '0 0 20px' }} />

            {/* Actions */}
            <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
              {modal !== 'create' && typeof modal === 'object' && (
                <>
                  <button
                    onClick={() => { onArchiveFeed?.(modal.id, !modal.is_archived); setModal(null); }}
                    style={{ flex: 1, background: 'transparent', border: '1px solid var(--line)', color: 'var(--text-faint)', borderRadius: '8px', padding: '8px 14px', cursor: 'pointer', fontSize: '0.82rem', fontFamily: 'var(--font-body)', transition: 'all 0.12s' }}
                    onMouseEnter={e => { (e.currentTarget as HTMLElement).style.borderColor = 'var(--line-strong)'; (e.currentTarget as HTMLElement).style.color = 'var(--text)'; }}
                    onMouseLeave={e => { (e.currentTarget as HTMLElement).style.borderColor = 'var(--line)'; (e.currentTarget as HTMLElement).style.color = 'var(--text-faint)'; }}
                  >{modal.is_archived ? 'Разархивировать' : 'В архив'}</button>
                  {SHARING_ENABLED && modal.encryption_key && (
                    <button
                      onClick={() => openShare(modal)}
                      style={{ flex: 1, background: 'transparent', border: '1px solid var(--line)', color: 'var(--text-faint)', borderRadius: '8px', padding: '8px 14px', cursor: 'pointer', fontSize: '0.82rem', fontFamily: 'var(--font-body)', transition: 'all 0.12s' }}
                      onMouseEnter={e => { (e.currentTarget as HTMLElement).style.borderColor = 'var(--line-strong)'; (e.currentTarget as HTMLElement).style.color = 'var(--text)'; }}
                      onMouseLeave={e => { (e.currentTarget as HTMLElement).style.borderColor = 'var(--line)'; (e.currentTarget as HTMLElement).style.color = 'var(--text-faint)'; }}
                    >Поделиться</button>
                  )}
                  {onExportFeedMD && (
                    <button
                      onClick={() => { onExportFeedMD(modal.id, modal.name); setModal(null); }}
                      style={{ flex: 1, background: 'transparent', border: '1px solid var(--line)', color: 'var(--text-faint)', borderRadius: '8px', padding: '8px 14px', cursor: 'pointer', fontSize: '0.82rem', fontFamily: 'var(--font-body)', transition: 'all 0.12s' }}
                      onMouseEnter={e => { (e.currentTarget as HTMLElement).style.borderColor = 'var(--line-strong)'; (e.currentTarget as HTMLElement).style.color = 'var(--text)'; }}
                      onMouseLeave={e => { (e.currentTarget as HTMLElement).style.borderColor = 'var(--line)'; (e.currentTarget as HTMLElement).style.color = 'var(--text-faint)'; }}
                    >В Markdown</button>
                  )}
                </>
              )}
              <button
                onClick={() => setModal(null)}
                style={{ flex: 1, background: 'transparent', border: '1px solid var(--line)', color: 'var(--text-sub)', borderRadius: '8px', padding: '8px 14px', cursor: 'pointer', fontSize: '0.82rem', fontFamily: 'var(--font-body)' }}
              >Отмена</button>
              <button
                onClick={handleSave}
                disabled={!modalName.trim()}
                style={{ flex: 1, background: 'var(--text)', border: 'none', color: 'var(--bg)', borderRadius: '8px', padding: '8px 14px', cursor: 'pointer', fontWeight: 600, fontSize: '0.82rem', opacity: modalName.trim() ? 1 : 0.4, fontFamily: 'var(--font-body)', transition: 'opacity 0.12s' }}
              >
                {modal === 'create' ? 'Создать' : 'Сохранить'}
              </button>
            </div>
          </div>
        </div>
      ), document.body)}
    </>
  );
};
