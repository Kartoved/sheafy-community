import React, { useEffect, useCallback, useRef, useState, useMemo } from 'react';
import { newNoteId } from '../utils/ids';
import { ATTACHMENTS_ENABLED } from '../featureFlags';
import { IconX } from './icons';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import TaskList from '@tiptap/extension-task-list';
import Placeholder from '@tiptap/extension-placeholder';
import CodeBlock from '@tiptap/extension-code-block';
import Underline from '@tiptap/extension-underline';
import Link from '@tiptap/extension-link';
import { getEnterToSend } from '../hotkeys/enterToSend';
import { getDefaultNoteStatus, useDefaultNoteStatus, defaultNotePropsJson } from '../utils/defaultNoteStatus';
import { saveToOpfs, getFileType } from '../utils/opfsFiles';
import { safeHref } from '../utils/safeUrl';
import { consumePendingBacklink } from '../utils/backlinkClipboard';
import '../editorTheme.css';

import { ThreeStateTaskItem } from '../editor/extensions/ThreeStateTaskItem';
import { AttachmentExtension } from '../editor/extensions/Attachment';
import { BacklinkDropdown } from './BacklinkDropdown';
import { showToast } from './Toast';
import { RecurrenceChip } from './NoteCard';
import { SkillChip, NoteSkill } from './SkillChip';
import { getNoteKind } from '../utils/noteKind';
import { statusLabel } from '../utils/statusLabels';
import { DatePicker } from './DatePicker';
import { EstimateChip } from './EstimateChip';
import { parseEstimate } from '../utils/pomodoroEstimate';
import { getAllSkillNames } from '../db/notesCache';
import { useRpgMode } from '../hooks/useRpgMode';
import { SnSelect } from './SnSelect';
import { createBacklinkExtension, BacklinkSuggestionCallbacks } from '../editor/extensions/BacklinkExtension';
import { createHashtagExtension, HashtagCallbacks } from '../editor/extensions/HashtagExtension';
import { HashtagDropdown } from './HashtagDropdown';
import { useDB } from '../db/DBContext';
import { useCrypto } from '../crypto/CryptoContext';
import { HashtagHighlighter } from '../editor/extensions/HashtagHighlighter';
import { safeAreaPadding } from '../layout/safeArea';
import { openInternalLink } from '../utils/openInternalLink';

// ─── SVG Icon primitives ──────────────────────────────────────────────
const Ic = ({ d, size = 15 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
    style={{ display: 'block', pointerEvents: 'none' }}>
    <path d={d} />
  </svg>
);

// ─── Toolbar Component ────────────────────────────────────────────────
function Toolbar({
    editor, onUpload, onExpand, zenMode, onCancel,
    onInsertBacklink, onInsertHashtag,
}: {
    editor: any; onUpload: (files: FileList | File[]) => void; onExpand?: (ast: string) => void;
    zenMode?: boolean; onCancel?: () => void;
    onInsertBacklink?: () => void;
    onInsertHashtag?: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [linkPopup, setLinkPopup] = React.useState(false);
  const [linkUrl, setLinkUrl] = React.useState('');

  // The bail-out belongs BELOW the hooks. `editor` is null until useEditor has
  // an instance, so returning first meant this component rendered 0 hooks and
  // then 3 — "Rendered more hooks than during the previous render".
  if (!editor) return null;

  const btn: React.CSSProperties = {
    background: 'none', border: 'none',
    color: 'var(--text-faint)',
    borderRadius: 'var(--radius)',
    padding: '4px 5px',
    cursor: 'pointer',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    transition: 'color 0.12s, background 0.12s',
    lineHeight: 1,
  };
  const btnHover = (e: React.MouseEvent<HTMLButtonElement>, enter: boolean) => {
    (e.currentTarget as HTMLButtonElement).style.color = enter ? 'var(--text)' : 'var(--text-faint)';
    (e.currentTarget as HTMLButtonElement).style.background = enter ? 'var(--bg-hover)' : 'transparent';
  };
  const activeStyle: React.CSSProperties = { ...btn, color: 'var(--text)', background: 'var(--bg-active)' };

  // Text-label buttons (B I U S H2 </>) keep font styling
  const textBtn = (extra?: React.CSSProperties): React.CSSProperties => ({
    ...btn,
    fontFamily: 'var(--font-mono)',
    fontSize: '0.78rem',
    fontWeight: 600,
    letterSpacing: '0',
    ...extra,
  });
  const textActive = (extra?: React.CSSProperties): React.CSSProperties => ({
    ...activeStyle,
    fontFamily: 'var(--font-mono)',
    fontSize: '0.78rem',
    fontWeight: 600,
    letterSpacing: '0',
    ...extra,
  });

  const gap = <div className="editor-toolbar-sep" style={{ width: '1px', height: '14px', background: 'var(--line)', margin: '0 4px', alignSelf: 'center', flexShrink: 0 }} />;

  const applyLink = () => {
    if (linkUrl) {
      // Normalize: add `https://` for schemeless input, reject dangerous schemes.
      const href = safeHref(linkUrl);
      if (href === '#') { setLinkPopup(false); setLinkUrl(''); return; }
      if (editor.state.selection.empty) {
        editor.chain().focus().insertContent({
          type: 'text',
          text: linkUrl,
          marks: [{ type: 'link', attrs: { href } }]
        }).run();
      } else {
        editor.chain().focus().setLink({ href }).run();
      }
    } else {
      editor.chain().focus().unsetLink().run();
    }
    setLinkPopup(false);
    setLinkUrl('');
  };

  return (
    <div style={zenMode ? { display: 'contents' } : { marginBottom: '8px', paddingBottom: '8px', borderBottom: '1px solid var(--line)' }}>
      {zenMode && onCancel && (
        <button
          type="button"
          onClick={onCancel}
          style={{
            display: 'flex', alignItems: 'center', gap: '5px',
            background: 'none', border: 'none',
            color: 'var(--text-sub)', cursor: 'pointer',
            fontSize: '0.9rem', fontFamily: 'var(--font-body)',
            padding: '4px 0', flexShrink: 0,
            touchAction: 'manipulation',
          }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ pointerEvents: 'none' }}>
            <path d="M19 12H5M12 5l-7 7 7 7" />
          </svg>
          Назад
        </button>
      )}
      <div className="editor-toolbar-inner" style={{ display: 'flex', gap: '1px', alignItems: 'center', flexWrap: 'wrap' }}>

        {/* ── Format ── */}
        <button type="button" title="Жирный"
          style={editor.isActive('bold') ? textActive({ fontWeight: 700 }) : textBtn({ fontWeight: 700 })}
          onMouseEnter={e => btnHover(e, true)} onMouseLeave={e => btnHover(e, false)}
          onClick={() => editor.chain().focus().toggleBold().run()}>B</button>

        <button type="button" title="Курсив"
          style={editor.isActive('italic') ? textActive({ fontStyle: 'italic' }) : textBtn({ fontStyle: 'italic' })}
          onMouseEnter={e => btnHover(e, true)} onMouseLeave={e => btnHover(e, false)}
          onClick={() => editor.chain().focus().toggleItalic().run()}>I</button>

        <button type="button" title="Подчёркнутый"
          style={editor.isActive('underline') ? textActive({ textDecoration: 'underline' }) : textBtn({ textDecoration: 'underline' })}
          onMouseEnter={e => btnHover(e, true)} onMouseLeave={e => btnHover(e, false)}
          onClick={() => editor.chain().focus().toggleUnderline().run()}>U</button>

        <button type="button" title="Зачёркнутый"
          style={editor.isActive('strike') ? textActive({ textDecoration: 'line-through' }) : textBtn({ textDecoration: 'line-through' })}
          onMouseEnter={e => btnHover(e, true)} onMouseLeave={e => btnHover(e, false)}
          onClick={() => editor.chain().focus().toggleStrike().run()}>S</button>

        {gap}

        {/* ── Structure ── */}
        <button type="button" title="Заголовок H2"
          style={editor.isActive('heading', { level: 2 }) ? textActive() : textBtn()}
          onMouseEnter={e => btnHover(e, true)} onMouseLeave={e => btnHover(e, false)}
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}>H2</button>

        <button type="button" title="Блок кода"
          style={editor.isActive('codeBlock') ? textActive() : textBtn()}
          onMouseEnter={e => btnHover(e, true)} onMouseLeave={e => btnHover(e, false)}
          onClick={() => editor.chain().focus().toggleCodeBlock().run()}>&lt;/&gt;</button>

        {gap}

        {/* ── Lists — SVG icons ── */}
        <button type="button" title="Маркированный список"
          style={editor.isActive('bulletList') ? activeStyle : btn}
          onMouseEnter={e => btnHover(e, true)} onMouseLeave={e => btnHover(e, false)}
          onClick={() => editor.chain().focus().toggleBulletList().run()}>
          <Ic d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />
        </button>

        <button type="button" title="Нумерованный список"
          style={editor.isActive('orderedList') ? activeStyle : btn}
          onMouseEnter={e => btnHover(e, true)} onMouseLeave={e => btnHover(e, false)}
          onClick={() => editor.chain().focus().toggleOrderedList().run()}>
          <Ic d="M10 6h11M10 12h11M10 18h11M4 6h.01M4 12h.01M4 18h.01" />
        </button>

        <button type="button" title="Чеклист"
          style={editor.isActive('taskList') ? activeStyle : btn}
          onMouseEnter={e => btnHover(e, true)} onMouseLeave={e => btnHover(e, false)}
          onClick={() => editor.chain().focus().toggleTaskList().run()}>
          <Ic d="M9 11l3 3L22 4M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11" />
        </button>

        {gap}

        {/* ── Links ── */}
        <button type="button" title="Внешняя ссылка"
          style={editor.isActive('link') ? activeStyle : btn}
          onMouseEnter={e => btnHover(e, true)} onMouseLeave={e => btnHover(e, false)}
          onClick={() => { setLinkUrl(editor.getAttributes('link').href || ''); setLinkPopup(v => !v); }}>
          <Ic d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71" />
        </button>

        <button type="button" title="Ссылка на шиф [["
          style={btn}
          onMouseEnter={e => btnHover(e, true)} onMouseLeave={e => btnHover(e, false)}
          onClick={() => onInsertBacklink?.()}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block', pointerEvents: 'none' }}>
            <text x="3" y="17" fontSize="14" fontWeight="700" fill="currentColor" stroke="none" fontFamily="var(--font-mono)">[[</text>
          </svg>
        </button>

        <button type="button" title="Хештег #"
          style={textBtn({ fontWeight: 700, fontSize: '0.95rem' })}
          onMouseEnter={e => btnHover(e, true)} onMouseLeave={e => btnHover(e, false)}
          onClick={() => onInsertHashtag?.()}>#</button>

        {gap}

        {/* ── Attach + Expand ── */}
        {ATTACHMENTS_ENABLED && (
          <button type="button" title="Прикрепить файл / изображение / видео"
            style={btn}
            onMouseEnter={e => btnHover(e, true)} onMouseLeave={e => btnHover(e, false)}
            onClick={() => fileInputRef.current?.click()}>
            <Ic d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48" />
          </button>
        )}

        {!zenMode && (
          <button type="button" title="Раскрыть шиф"
            style={btn}
            onMouseEnter={e => btnHover(e, true)} onMouseLeave={e => btnHover(e, false)}
            onClick={() => onExpand?.(JSON.stringify(editor.getJSON()))}>
            <Ic d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
          </button>
        )}

        {ATTACHMENTS_ENABLED && (
          <input ref={fileInputRef} type="file" multiple accept="*/*" style={{ display: 'none' }}
            onChange={(e) => { if (e.target.files?.length) { onUpload(e.target.files); e.target.value = ''; } }} />
        )}
      </div>

      {linkPopup && (
        <div style={{ display: 'flex', gap: '4px', marginTop: '6px' }}>
          <input
            autoFocus type="text" placeholder="https://..."
            value={linkUrl} onChange={e => setLinkUrl(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') applyLink(); if (e.key === 'Escape') setLinkPopup(false); }}
            style={{ flex: 1, background: 'var(--bg)', border: '1px solid var(--line)', borderRadius: 'var(--radius)', color: 'var(--text)', fontSize: '0.82rem', padding: '3px 8px', outline: 'none', fontFamily: 'var(--font-body)' }}
          />
          <button type="button" onClick={applyLink} style={{ ...btn, color: 'var(--text)', border: '1px solid var(--line)', padding: '3px 10px', borderRadius: 'var(--radius)', fontFamily: 'var(--font-body)', fontSize: '0.82rem' }}>OK</button>
          <button type="button" onClick={() => setLinkPopup(false)} style={{ ...btn, border: '1px solid var(--line)', padding: '4px 6px', borderRadius: 'var(--radius)', display: 'flex', alignItems: 'center' }}><IconX size={13} /></button>
        </div>
      )}
    </div>
  );
}

// ─── Properties Selectors ─────────────────────────────────────────────
const STATUSES = ['note', 'todo', 'doing', 'done', 'archived'];

// ─── hasTextContent helper ────────────────────────────────────────────
const hasTextContent = (json: any): boolean => {
  if (!json) return false;
  const check = (node: any): boolean => {
    if (node.type === 'text' && (node.text || '').trim().length > 0) return true;
    if (node.type === 'attachment' && node.attrs?.src) return true;
    return (node.content || node.children || []).some(check);
  };
  return check(json);
};

// ─── Upload Progress Ring ─────────────────────────────────────────────
const UploadRing = ({ done, total }: { done: number; total: number }) => {
  const r = 14;
  const circ = 2 * Math.PI * r;
  const progress = total > 0 ? done / total : 0;
  const dash = circ * progress;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
      <svg width="34" height="34" viewBox="0 0 34 34" style={{ flexShrink: 0 }}>
        {/* Track */}
        <circle cx="17" cy="17" r={r} fill="none" stroke="rgba(255,255,255,0.1)" strokeWidth="3" />
        {/* Progress arc */}
        <circle
          cx="17" cy="17" r={r}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="3"
          strokeDasharray={`${dash} ${circ}`}
          strokeLinecap="round"
          transform="rotate(-90 17 17)"
          style={{ transition: 'stroke-dasharray 0.2s ease' }}
        />
        <text x="17" y="21" textAnchor="middle" fontSize="9" fill="var(--text-muted)">{done}/{total}</text>
      </svg>
    </div>
  );
};

// ─── TweetEditor ──────────────────────────────────────────────────────
export const TweetEditor = ({
  onSubmit,
  onCancel,
  placeholder,
  buttonText = 'Шифнуть',
  initialAst,
  initialPropsStr,
  onExpand,
  zenMode,
  autoFocus,
  feedId = null,
  draftKey,
  draftBase,
}: {
  onSubmit: (ast: string, propsJson: string) => void;
  onCancel?: () => void;
  placeholder: string;
  buttonText?: string;
  initialAst?: string;
  initialPropsStr?: string;
  onExpand?: (ast: string, propsJson: string) => void;
  zenMode?: boolean;
  autoFocus?: boolean;
  feedId?: string | null;
  // When set, the in-progress draft is autosaved (encrypted) to localStorage
  // under this key and restored on mount, so an unsent note survives reload.
  draftKey?: string;
  /**
   * The `updated_at` of the note being edited. Its presence marks this as an
   * EDIT draft, which changes two things: the draft outranks `initialAst` when
   * seeding (an unsaved edit is newer than the note's saved text), and the
   * draft is thrown away if the note has since changed elsewhere — restoring it
   * then would silently revert whatever arrived from the other device.
   */
  draftBase?: number;
}) => {
  const db = useDB();
  const { encrypt, decrypt, encryptForFeed } = useCrypto();
  const [rpgEnabled] = useRpgMode();

  const [editorKey, setEditorKey] = useState(0);
  const initP = initialPropsStr ? JSON.parse(initialPropsStr) : {};
  const [type, setType] = useState(initP.type || 'sheaf');
  // A fresh draft (no initial props, or `{}`) defaults to 'todo' — GTD inbox.
  // Only honor 'note' kind when explicitly set on an existing entry.
  const isNewEntry = !initialPropsStr || Object.keys(initP).length === 0;
  const [status, setStatus] = useState(
    isNewEntry ? getDefaultNoteStatus() :
    getNoteKind(initP) === 'note' ? 'note' :
    (initP.status && initP.status !== 'none' ? initP.status : 'todo')
  );
  const [date, setDate] = useState(initP.date || '');
  const [recurrence, setRecurrence] = useState(initP.recurrence || '');
  const [skill, setSkill] = useState<NoteSkill | undefined>(initP.skill);
  const [estimate, setEstimate] = useState<number | null>(parseEstimate(initP.estimate));

  // Settings opens as a modal over the composer, so the default-status
  // preference can change while a blank draft sits here. Follow it live —
  // but a status the user picked by hand in THIS draft outranks the setting.
  const statusTouchedRef = useRef(false);
  const handleStatusChange = useCallback((next: string) => {
    statusTouchedRef.current = true;
    setStatus(next);
  }, []);
  const preferredStatus = useDefaultNoteStatus();
  useEffect(() => {
    if (!isNewEntry || statusTouchedRef.current) return;
    setStatus(preferredStatus);
  }, [preferredStatus, isNewEntry]);

  // ── Backlink dropdown state ──
  const [blActive, setBlActive] = useState(false);
  const [blQuery, setBlQuery] = useState<string | null>(null);
  const [blPos, setBlPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  // ── Hashtag dropdown state ──
  const [htActive, setHtActive] = useState(false);
  const [htQuery, setHtQuery] = useState('');
  const [htPos, setHtPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  // Ref holding current suggestion command (set by BacklinkExtension on open)
  const blCommandRef = useRef<((item: { id: string; title: string }) => void) | null>(null);
  // Ref holding BacklinkDropdown's key handler (updated each render by the dropdown)
  const blDropdownKeyRef = useRef<((e: KeyboardEvent) => boolean) | null>(null);
  // Stable ref passed to the extension — updated every render so extension always gets fresh callbacks
  const blCallbacksRef = useRef<BacklinkSuggestionCallbacks>({
    onOpen: () => {}, onUpdate: () => {}, onClose: () => {}, onKeyDown: () => false,
  });
  blCallbacksRef.current = {
    onOpen: ({ query, clientRect, command }) => {
      blCommandRef.current = command;
      setBlActive(true);
      setBlQuery(query);
      const rect = clientRect?.();
      if (rect) setBlPos({ top: rect.bottom + 6, left: rect.left });
    },
    onUpdate: ({ query, clientRect, command }) => {
      blCommandRef.current = command;
      setBlQuery(query);
      const rect = clientRect?.();
      if (rect) setBlPos({ top: rect.bottom + 6, left: rect.left });
    },
    onClose: () => {
      setBlActive(false);
      setBlQuery(null);
      blCommandRef.current = null;
    },
    onKeyDown: (event) => blDropdownKeyRef.current?.(event) ?? false,
  };

  // Extension created once; reads callbacks via stable ref
  const backlinkExt = useMemo(() => createBacklinkExtension(blCallbacksRef), []);

  // ── Hashtag suggestion ──
  const htCommandRef = useRef<((tag: string) => void) | null>(null);
  const htDropdownKeyRef = useRef<((e: KeyboardEvent) => boolean) | null>(null);
  const htCallbacksRef = useRef<HashtagCallbacks>({
    onOpen: () => {}, onUpdate: () => {}, onClose: () => {}, onKeyDown: () => false,
  });
  const getHtPos = (clientRect: (() => DOMRect | null) | null) => {
    const rect = clientRect?.();
    if (rect) return { top: rect.bottom + 6, left: rect.left };
    // Fallback: position below the editor container when decorator rect unavailable
    const containerRect = editorContainerRef.current?.getBoundingClientRect();
    if (containerRect) return { top: containerRect.bottom + 4, left: containerRect.left + 8 };
    return null;
  };

  htCallbacksRef.current = {
    onOpen: ({ query, clientRect, command }) => {
      htCommandRef.current = command;
      setHtActive(true);
      setHtQuery(query);
      const pos = getHtPos(clientRect);
      if (pos) setHtPos(pos);
    },
    onUpdate: ({ query, clientRect, command }) => {
      htCommandRef.current = command;
      setHtQuery(query);
      const pos = getHtPos(clientRect);
      if (pos) setHtPos(pos);
    },
    onClose: () => { setHtActive(false); setHtQuery(''); htCommandRef.current = null; },
    onKeyDown: (event) => htDropdownKeyRef.current?.(event) ?? false,
  };
  const hashtagExt = useMemo(() => createHashtagExtension(htCallbacksRef), []);

  // Upload ref — stable callback for editorProps (avoids stale closure)
  const uploadFilesRef = useRef<(files: FileList | File[]) => void>(() => {});
  // Submit ref — avoids stale closure in handleKeyDown
  const handleSubmitRef = useRef<() => void>(() => {});
  // Upload progress: { done, total } | null
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null);
  const editorRef = useRef<any>(null);
  const editorContainerRef = useRef<HTMLDivElement>(null);
  // Debounce timer for autosaving the draft to localStorage, plus the content
  // that timer has not written yet. Keeping the pending value (rather than just
  // the handle) lets us flush it early — see the visibility effect below.
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDraftRef = useRef<unknown>(null);
  // useEditor's onUpdate closure is built once, so it reaches the current
  // writer through this ref rather than capturing a stale one.
  const writeDraftRef = useRef<() => void>(() => {});

  const initialContent = React.useMemo(() => {
    if (!initialAst) return undefined;
    try { return JSON.parse(initialAst); } catch { return undefined; }
  }, [initialAst]);

  // Restore a previously autosaved draft. Re-read on editorKey bump so that
  // after a submit (which clears the stored draft) the remount seeds empty.
  //
  // Stored shape is { doc, base? }; a bare doc is the older format and still
  // reads. `isEdit` marks a draft that belongs to the note we're editing right
  // now, which is the only case where the draft outranks initialAst.
  // Frozen at mount. If the note is edited elsewhere WHILE this editor is open,
  // that must not retroactively invalidate the draft the user is typing into —
  // staleness is a question asked when seeding, not continuously. A fresh mount
  // (the next time the note is opened) asks it again against the new revision.
  const draftBaseRef = useRef(draftBase);

  const restoredDraft = React.useMemo((): { doc: any; isEdit: boolean } | undefined => {
    if (!draftKey) return undefined;
    const base0 = draftBaseRef.current;
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return undefined;
      const parsed = JSON.parse(decrypt(raw));
      const doc = parsed?.doc ?? parsed;
      const base = typeof parsed?.base === 'number' ? parsed.base : undefined;
      if (!doc) return undefined;

      if (base0 === undefined) return { doc, isEdit: false };
      if (base === base0) return { doc, isEdit: true };
      // The note moved on since this draft branched off it — drop the draft
      // rather than offer a revert to something already superseded.
      try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
      return undefined;
    } catch { return undefined; }
  }, [draftKey, editorKey]); // eslint-disable-line react-hooks/exhaustive-deps

  /** True while the editor is showing a recovered edit rather than the note. */
  const showingRestoredEdit = !!restoredDraft?.isEdit;

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        codeBlock: false, // We use our own
        // StarterKit v3 ships Link + Underline by default; we register
        // configured versions below (Link needs the note:// protocol), so
        // disable the built-ins to avoid "Duplicate extension names" which
        // breaks Suggestion plugin keys (hashtag/backlink dropdowns).
        link: false,
        underline: false,
        bulletList: { HTMLAttributes: { class: 'editor-ul' } },
        orderedList: { HTMLAttributes: { class: 'editor-ol' } },
        listItem: { HTMLAttributes: { class: 'editor-listitem' } },
        heading: { levels: [1, 2, 3] },
        blockquote: {},
      }),
      Underline,
      Link.configure({
        openOnClick: false,
        HTMLAttributes: { class: 'editor-link' },
        protocols: ['note'],
      }),
      CodeBlock.configure({
        HTMLAttributes: { class: 'editor-code-block' },
      }),
      TaskList.configure({
        HTMLAttributes: { class: 'editor-task-list' },
      }),
      ThreeStateTaskItem.configure({
        nested: true,
      }),
      AttachmentExtension,
      backlinkExt,
      hashtagExt,
      Placeholder.configure({
        placeholder,
      }),
      HashtagHighlighter,
    ],
    // An edit draft is by definition newer than the note's saved text, so it
    // wins. Everywhere else initialAst is the seed and the draft only fills in.
    content: showingRestoredEdit ? restoredDraft!.doc : (initialContent ?? restoredDraft?.doc),
    autofocus: autoFocus ? 'end' : false,
    onUpdate: ({ editor: ed }) => {
      if (!draftKey) return;
      pendingDraftRef.current = ed.getJSON();
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
      draftTimerRef.current = setTimeout(() => {
        draftTimerRef.current = null;
        writeDraftRef.current();
      }, 500);
    },
    editorProps: {
      attributes: {
        class: 'tiptap-editor',
        style: 'outline: none; min-height: 60px; padding: 4px; color: var(--text-main, #e2e8f0); line-height: 1.5;',
        'data-gramm': 'false',
        'data-gramm_editor': 'false',
        'data-enable-grammarly': 'false',
        'data-lpignore': 'true',
        'data-1p-ignore': 'true',
        'data-bwignore': 'true',
        'data-kpm-ignore': 'true',
        'data-dashlane-ignore': 'true',
        spellcheck: 'false',
      },
      // Intercept clicks on internal note:// links so the browser doesn't
      // try to navigate to them as real URLs (TipTap's openOnClick: false
      // disables its own handler but the <a> still triggers default nav).
      handleClick: (_view, _pos, event) => {
        const a = (event.target as HTMLElement | null)?.closest('a');
        const href = a?.getAttribute('href') || '';
        if (href.startsWith('note://')) {
          event.preventDefault();
          event.stopPropagation();
          const noteId = href.slice('note://'.length);
          openInternalLink(noteId);
          return true;
        }
        return false;
      },
      handleDrop: (_view, event) => {
        if (!ATTACHMENTS_ENABLED) return false; // let the browser ignore it
        const files = (event as DragEvent).dataTransfer?.files;
        if (files?.length) { event.preventDefault(); uploadFilesRef.current(files); return true; }
        return false;
      },
      handlePaste: (_view, event) => {
        const clipboardEvent = event as ClipboardEvent;
        // Only the FILE branch is gated — pasting text, and the backlink paste
        // below, must keep working.
        const files = ATTACHMENTS_ENABLED ? clipboardEvent.clipboardData?.files : undefined;
        if (files?.length) { event.preventDefault(); uploadFilesRef.current(files); return true; }

        // Backlink paste: if clipboard text matches a pending backlink → insert chip directly
        const text = clipboardEvent.clipboardData?.getData('text/plain') ?? '';
        const backlink = consumePendingBacklink(text);
        if (backlink) {
          event.preventDefault();
          const { state, dispatch } = _view;
          const schema = state.schema;
          const linkMark = schema.marks.link.create({ href: `note://${backlink.id}` });
          const textNode = schema.text(backlink.title, [linkMark]);
          const spaceNode = schema.text(' ');
          const from = state.selection.from;
          const tr = state.tr
            .insert(from, [textNode, spaceNode])
            .removeStoredMark(schema.marks.link);
          dispatch(tr);
          return true;
        }
        return false;
      },
      handleKeyDown: (_view, event) => {
        if (event.key !== 'Enter') return false;
        const mod = event.ctrlKey || event.metaKey;
        if (getEnterToSend()) {
          // Enter sends; any modifier (Ctrl/Cmd or Shift) makes a newline — the
          // escape hatch for multi-line notes / list items.
          if (mod || event.shiftKey) {
            event.preventDefault();
            editorRef.current?.commands.setHardBreak();
            return true;
          }
          event.preventDefault();
          handleSubmitRef.current();
          return true;
        }
        // Default: Ctrl/Cmd+Enter sends, plain Enter falls through to a newline.
        if (mod) {
          event.preventDefault();
          handleSubmitRef.current();
          return true;
        }
        return false;
      },
    },
    }, [editorKey, initialAst]);
  editorRef.current = editor;

  // ── Backlink: insert link via Suggestion command ──
  const handleBacklinkSelect = useCallback((id: string, title: string) => {
    blCommandRef.current?.({ id, title });
    setBlActive(false);
    setBlQuery(null);
  }, []);

  // ── Backlink: create new note and insert link ──
  const handleBacklinkCreate = useCallback(async (title: string) => {
    if (!editor) return;
    const noteId = newNoteId();
    const now = Date.now();
    const content = JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: title }] }] });
    // Feed-aware: a note stored in a FEK feed MUST be FEK-encrypted, else the
    // decrypt worker (which uses the feed's FEK, never master) can't read it
    // back → "[Ошибка расшифровки]".
    const encContent = feedId ? encryptForFeed(content, feedId) : encrypt(content);
    const props = defaultNotePropsJson();
    const encProps = feedId ? encryptForFeed(props, feedId) : encrypt(props);
    await db.exec(
      `INSERT INTO notes (id, parent_id, author_id, content, sort_key, properties, feed_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
      [noteId, null, 'local-user', encContent, now.toString(), encProps, feedId, now, now]
    );
    handleBacklinkSelect(noteId, title);
  }, [editor, db, encrypt, encryptForFeed, feedId, handleBacklinkSelect]);

  // ── Backlink: toolbar button handler ──
  const handleInsertBacklink = useCallback(() => {
    if (!editor) return;
    editor.chain().focus().insertContent('[[').run();
  }, [editor]);

  // ── Hashtag: toolbar button handler ──
  const handleInsertHashtag = useCallback(() => {
    if (!editor) return;
    // Insert a leading space if caret is mid-word, so the # opens the
    // suggestion plugin (which only triggers on word boundaries).
    const { state } = editor;
    const before = state.doc.textBetween(Math.max(0, state.selection.from - 1), state.selection.from, ' ');
    const prefix = before && !/\s/.test(before) ? ' #' : '#';
    editor.chain().focus().insertContent(prefix).run();
  }, [editor]);

  const uploadFiles = useCallback(async (files: FileList | File[]) => {
    if (!editor) return;
    // Single code-level choke point for writing an attachment to disk. The UI
    // paths are gated too, but this is the one that actually touches OPFS.
    if (!ATTACHMENTS_ENABLED) return;
    const arr = Array.from(files);
    setUploadProgress({ done: 0, total: arr.length });
    const nodes: any[] = [];
    for (let i = 0; i < arr.length; i++) {
      try {
        const src = await saveToOpfs(arr[i]);
        const fileType = getFileType(src);
        nodes.push({ type: 'attachment', attrs: { src, name: arr[i].name, size: arr[i].size, fileType } });
      } catch (e: any) {
        showToast(e.message ?? 'Ошибка загрузки файла', 'error');
      }
      setUploadProgress({ done: i + 1, total: arr.length });
    }
    setUploadProgress(null);
    if (nodes.length > 0) {
      editor.chain().focus().command(({ tr, state, dispatch }) => {
        if (!dispatch) return false;
        let pos = state.selection.to;
        for (const nodeJSON of nodes) {
          const node = state.schema.nodeFromJSON(nodeJSON);
          tr.insert(pos, node);
          pos += node.nodeSize;
        }
        dispatch(tr);
        return true;
      }).run();
    }
  }, [editor]);

  useEffect(() => { uploadFilesRef.current = uploadFiles; }, [uploadFiles]);

  /** Commit whatever the debounce hasn't written yet. No-op when nothing pends. */
  const flushDraft = useCallback(() => {
    if (!draftKey) return;
    const json = pendingDraftRef.current;
    if (json == null) return;
    pendingDraftRef.current = null;
    try {
      // Encrypt before disk — drafts are user content (threat model).
      if (hasTextContent(json as any)) {
        localStorage.setItem(draftKey, encrypt(JSON.stringify({ doc: json, base: draftBaseRef.current })));
      } else {
        localStorage.removeItem(draftKey);
      }
    } catch { /* ignore quota / serialization errors */ }
  }, [draftKey, encrypt]);
  useEffect(() => { writeDraftRef.current = flushDraft; }, [flushDraft]);

  // A mobile browser freezes timers the moment its tab is backgrounded and may
  // kill the page without ever running them, so a 500ms debounce is by itself
  // enough to lose the last thing typed — swiping the app away is the normal
  // way to leave. Commit on every exit signal instead. Unmount counts too:
  // closing the fullscreen composer tears this editor down.
  useEffect(() => {
    if (!draftKey) return;
    const flush = () => writeDraftRef.current();
    const onVisibility = () => { if (document.visibilityState === 'hidden') flush(); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
      if (draftTimerRef.current) { clearTimeout(draftTimerRef.current); draftTimerRef.current = null; }
      flush();
    };
  }, [draftKey]);

  /**
   * Drop the recovered draft and go back to the note's saved text. Bumping
   * editorKey re-creates the editor, which re-reads the (now absent) draft and
   * seeds from initialAst instead.
   */
  const discardRestoredDraft = useCallback(() => {
    if (draftKey) {
      if (draftTimerRef.current) { clearTimeout(draftTimerRef.current); draftTimerRef.current = null; }
      pendingDraftRef.current = null;
      try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
    }
    setEditorKey(k => k + 1);
  }, [draftKey]);

  const handleSubmit = useCallback(() => {
    if (!editor) return;
    const json = editor.getJSON();
    if (!hasTextContent(json)) return;

    // For note kind, strip task-only metadata so it doesn't linger on
    const payload: any = { type, status };
    if (status !== 'note') {
      payload.date = date;
      payload.recurrence = recurrence;
      if (skill) payload.skill = skill;
      if (estimate) payload.estimate = estimate;
    }
    // Editing merges over the stored props — null is how a cleared estimate gets removed.
    if (initialAst && !payload.estimate) payload.estimate = null;
    onSubmit(JSON.stringify(json), JSON.stringify(payload));

    // Committed — drop the autosaved draft so the remount seeds empty. Dropping
    // the pending value too, or the unmount flush would resurrect what we just sent.
    if (draftKey) {
      if (draftTimerRef.current) { clearTimeout(draftTimerRef.current); draftTimerRef.current = null; }
      pendingDraftRef.current = null;
      try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
    }

    if (!initialAst) {
      // Reset editor
      setEditorKey(k => k + 1);
      setType('sheaf');
      // Fresh blank draft — back to the preference, and no longer "touched".
      statusTouchedRef.current = false;
      setStatus(getDefaultNoteStatus());
      setDate('');
      setRecurrence('');
      setSkill(undefined);
      setEstimate(null);
    }
  }, [editor, type, status, date, recurrence, skill, estimate, onSubmit, initialAst, draftKey]);
  useEffect(() => { handleSubmitRef.current = handleSubmit; }, [handleSubmit]);
  
  // ── Escape: cancel reply / close zen ──
  useEffect(() => {
    if (!onCancel) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [onCancel]);

  const statusOptions = STATUSES.map(s => ({ value: s, label: statusLabel(s) }));

  return (
    <div ref={editorContainerRef} className="sn-composer" style={zenMode ? {
      position: 'fixed', inset: 0, zIndex: 3000,
      background: 'var(--bg)',
      color: 'var(--text)',
      display: 'flex', flexDirection: 'column',
      fontFamily: 'var(--font-body)',
      fontSize: '1.1rem',
      lineHeight: 1.8,
      height: 'var(--vvh, 100dvh)',
      ...safeAreaPadding,
    } : {
      position: 'relative',
      border: '1px solid var(--line)',
      borderRadius: 'var(--radius-lg)',
      padding: '14px 20px',
      background: 'var(--bg)',
      color: 'var(--text)',
      fontFamily: 'var(--font-body)',
      fontSize: '1rem',
      lineHeight: 1.85,
      letterSpacing: '0.01em',
    }}>
      <div style={zenMode ? { padding: '12px 24px', borderBottom: '1px solid var(--line)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'transparent' } : {}}>
        <Toolbar
            editor={editor}
            onUpload={(files) => uploadFiles(files)}
            onExpand={onExpand ? (ast) => onExpand(ast, JSON.stringify({ type, status, date, recurrence, ...(skill ? { skill } : {}), ...(estimate ? { estimate } : {}) })) : undefined}
            zenMode={zenMode}
            onCancel={onCancel}
            onInsertBacklink={handleInsertBacklink}
            onInsertHashtag={handleInsertHashtag}
        />
      </div>

      {showingRestoredEdit && (
        <div
          role="status"
          style={{
            display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap',
            margin: zenMode ? '12px 24px 0' : '0 0 10px',
            padding: '8px 12px',
            border: '1px solid var(--line)',
            borderRadius: 'var(--radius)',
            background: 'var(--bg-hover)',
            fontSize: '0.78rem',
            color: 'var(--text-sub)',
            fontFamily: 'var(--font-body)',
          }}
        >
          <span>Восстановлен несохранённый черновик</span>
          <button
            type="button"
            onClick={discardRestoredDraft}
            style={{
              marginLeft: 'auto', padding: '3px 10px', cursor: 'pointer',
              background: 'transparent', color: 'var(--text-sub)',
              border: '1px solid var(--line)', borderRadius: 'var(--radius)',
              font: 'inherit',
            }}
          >
            Вернуть исходный текст
          </button>
        </div>
      )}

      <div style={zenMode ? { flex: 1, overflowY: 'auto', padding: '60px 40px', maxWidth: '840px', margin: '0 auto', width: '100%', boxSizing: 'border-box' } : { position: 'relative' }}>
        <EditorContent editor={editor} />
      </div>

      {blActive && (
        <BacklinkDropdown
          query={blQuery ?? ''}
          feedId={feedId}
          position={blPos}
          onSelect={(note) => handleBacklinkSelect(note.id, note.title)}
          onCreateNew={handleBacklinkCreate}
          onClose={() => { setBlActive(false); setBlQuery(null); }}
          keyHandlerRef={blDropdownKeyRef}
        />
      )}

      {htActive && (
        <HashtagDropdown
          query={htQuery}
          position={htPos}
          onSelect={(tag) => { htCommandRef.current?.(tag); setHtActive(false); }}
          onClose={() => setHtActive(false)}
          keyHandlerRef={htDropdownKeyRef}
        />
      )}



      <div style={zenMode ? {
        display: 'flex', flexWrap: 'wrap', gap: '16px', alignItems: 'center',
        padding: '16px 24px', borderTop: '1px solid var(--line)', background: 'transparent',
      } : {
        display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center',
        marginTop: '10px', paddingTop: '10px', borderTop: '1px solid var(--line)',
      }}>
        <SnSelect
          value={status}
          onChange={handleStatusChange}
          options={statusOptions}
          style={{ color: 'var(--text-sub)' }}
          minWidth={100}
        />
        {status !== 'note' && (
          <>
            <DatePicker value={date} onChange={setDate} style={{ color: date ? 'var(--text-sub)' : 'var(--text-faint)' }} />
            <RecurrenceChip value={recurrence} onChange={setRecurrence} />
            <EstimateChip estimate={estimate} onChange={setEstimate} />
            {rpgEnabled && (
              <SkillChip value={skill} onChange={setSkill} existingNames={getAllSkillNames()} />
            )}
          </>
        )}

        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '8px' }}>
          {uploadProgress && <UploadRing done={uploadProgress.done} total={uploadProgress.total} />}
          {onCancel && !zenMode && (
            <button
              type="button"
              className="sn-cancel-btn"
              onClick={onCancel}
              style={{ background: 'transparent', border: '1px solid var(--line)', color: 'var(--text-sub)', padding: '8px 18px', borderRadius: 'var(--radius)', cursor: 'pointer', fontWeight: 500, fontFamily: 'var(--font-body)', fontSize: '0.9rem' }}
            >Отмена</button>
          )}
          <button type="button" className="sn-publish-btn" onClick={handleSubmit} disabled={!!uploadProgress} style={{ background: 'var(--accent)', border: 'none', color: '#fff', padding: '8px 32px', borderRadius: 'var(--radius)', cursor: uploadProgress ? 'not-allowed' : 'pointer', fontWeight: 600, fontFamily: 'var(--font-body)', fontSize: '0.9rem', opacity: uploadProgress ? 0.6 : 1 }}>{buttonText}</button>
        </div>
      </div>
    </div>
  );
};

