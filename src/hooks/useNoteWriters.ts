import { useCallback } from 'react';
import { useDB } from '../db/DBContext';
import { useCrypto } from '../crypto/CryptoContext';
import { addOptimistic, removeOptimistic } from '../db/optimisticNotes';
import { putDecryptCache } from '../db/notesCache';
import { FekMissingError } from '../crypto/feedCipher';
import { showToast } from '../components/Toast';
import type { Note } from '../db/hooks';
import { newNoteId } from '../utils/ids';
import { pluralRu } from '../utils/pluralRu';

// Shared FEK error funnel. Returns true if the error was a missing FEK
// (caller bails); false means caller should rethrow / handle normally.
function handleFekError(err: unknown): boolean {
  if (err instanceof FekMissingError) {
    showToast('Ключ шифрования потока не загружен — сохранение невозможно. Перезагрузите приложение или проверьте invite.', 'error');
    return true;
  }
  return false;
}

const uid = newNoteId;

export interface UseNoteWritersArgs {
  activeFeedId: string | null;
  focusedTweetId: string | null;
  allNotes: Note[];
  setReplyingToTweetId: (id: string | null) => void;
  setEditingTweet: (note: any) => void;
  setCopyNoteModal: (modal: any) => void;
}

/** A note to create, with its replies — see `insertNoteTree`. */
export interface NoteTreeNode {
  astText: string;
  propsJson: string;
  children: NoteTreeNode[];
}

export interface NoteWriters {
  feedEncrypt: (text: string) => string;
  handleFekError: (err: unknown) => boolean;
  insertRootNote: (astText: string, propsJson: string) => Promise<void>;
  handleInlineReply: (parentId: string, astText: string, propsJson: string) => Promise<void>;
  insertNoteTree: (parentId: string | null, nodes: NoteTreeNode[]) => Promise<number>;
  handleEditSubmit: (noteId: string, astText: string, propsJson: string) => Promise<void>;
  handleRenameTag: (oldTag: string, newTag: string) => Promise<void>;
  handleRenameSkill: (oldName: string, newName: string) => Promise<void>;
  executeCopyNote: (noteId: string, sourceFeedId: string | null, targetFeedId: string | null) => Promise<void>;
}

export function useNoteWriters({
  activeFeedId, focusedTweetId, allNotes,
  setReplyingToTweetId, setEditingTweet, setCopyNoteModal,
}: UseNoteWritersArgs): NoteWriters {
  const db = useDB();
  const { encrypt, decrypt, encryptForFeed, decryptForFeed, nostrPubKey } = useCrypto();

  const feedEncrypt = useCallback((text: string) => {
    if (activeFeedId) return encryptForFeed(text, activeFeedId);
    return encrypt(text);
  }, [activeFeedId, encryptForFeed, encrypt]);

  const insertRootNote = useCallback(async (astText: string, propsJson: string) => {
    if (!activeFeedId) return;
    const id = 'note-' + uid();
    const now = Date.now();
    // Optimistic: card appears in the same React tick the user submitted.
    // Pre-seed the decrypt cache so the next real fetch is a sync hit.
    putDecryptCache(id, now, astText, propsJson);
    addOptimistic({
      id, parent_id: focusedTweetId, author_id: nostrPubKey,
      content: astText, sort_key: now.toString(), properties: propsJson,
      view_mode: '', feed_id: activeFeedId,
      created_at: now, updated_at: now,
      is_deleted: 0, is_pinned: 0, depth: focusedTweetId ? 1 : 0,
    });
    try {
      await db.exec(
        `INSERT INTO notes (id, parent_id, author_id, content, sort_key, properties, feed_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
        [id, focusedTweetId, nostrPubKey, feedEncrypt(astText), now.toString(), feedEncrypt(propsJson), activeFeedId, now, now]
      );
    } catch (err) {
      removeOptimistic(id);
      if (handleFekError(err)) throw err;
      throw err;
    }
  }, [db, activeFeedId, focusedTweetId, nostrPubKey, feedEncrypt]);

  const handleInlineReply = useCallback(async (parentId: string, astText: string, propsJson: string) => {
    if (!activeFeedId) return;
    const id = 'note-' + uid();
    const now = Date.now();
    putDecryptCache(id, now, astText, propsJson);
    addOptimistic({
      id, parent_id: parentId, author_id: nostrPubKey,
      content: astText, sort_key: now.toString(), properties: propsJson,
      view_mode: '', feed_id: activeFeedId,
      created_at: now, updated_at: now,
      is_deleted: 0, is_pinned: 0, depth: 1,
    });
    try {
      await db.exec(
        `INSERT INTO notes (id, parent_id, author_id, content, sort_key, properties, feed_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
        [id, parentId, nostrPubKey, feedEncrypt(astText), now.toString(), feedEncrypt(propsJson), activeFeedId, now, now]
      );
      setReplyingToTweetId(null);
    } catch (err) {
      removeOptimistic(id);
      if (handleFekError(err)) return;
      throw err;
    }
  }, [db, activeFeedId, nostrPubKey, feedEncrypt, setReplyingToTweetId]);

  // Create several notes at once, nested, under `parentId` (null = feed root) —
  // the AI chat's "Создать" on proposed notes. Same encrypted insert as the
  // composer; the caller passes plain content, encryption happens here.
  //
  // Order: siblings keep the order they were given. Roots list newest-first,
  // so their timestamps count DOWN; replies list by sort_key, so it counts up.
  // Returns how many notes were written.
  const insertNoteTree = useCallback(async (parentId: string | null, nodes: NoteTreeNode[]): Promise<number> => {
    if (!activeFeedId) return 0;
    const base = Date.now();
    let written = 0;
    const insertLevel = async (pid: string | null, level: NoteTreeNode[], depth: number) => {
      for (let i = 0; i < level.length; i++) {
        const node = level[i];
        const id = 'note-' + uid();
        const ts = pid === null ? base + (level.length - i) : base + i;
        const encContent = feedEncrypt(node.astText);
        const encProps = feedEncrypt(node.propsJson);
        putDecryptCache(id, ts, node.astText, node.propsJson);
        addOptimistic({
          id, parent_id: pid, author_id: nostrPubKey,
          content: node.astText, sort_key: ts.toString(), properties: node.propsJson,
          view_mode: '', feed_id: activeFeedId,
          created_at: ts, updated_at: ts,
          is_deleted: 0, is_pinned: 0, depth,
        });
        try {
          await db.exec(
            `INSERT INTO notes (id, parent_id, author_id, content, sort_key, properties, feed_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
            [id, pid, nostrPubKey, encContent, ts.toString(), encProps, activeFeedId, ts, ts]
          );
        } catch (err) {
          removeOptimistic(id);
          handleFekError(err);
          throw err;
        }
        written++;
        await insertLevel(id, node.children, depth + 1);
      }
    };
    await insertLevel(parentId, nodes, parentId ? 1 : 0);
    return written;
  }, [db, activeFeedId, nostrPubKey, feedEncrypt]);

  const handleEditSubmit = useCallback(async (noteId: string, astText: string, propsJson: string) => {
    // Lookup the feed_id and existing properties of this note
    const rows = await db.execO(`SELECT feed_id, properties FROM notes WHERE id = ?`, [noteId]) as any[];
    const noteFeedId = rows[0]?.feed_id || activeFeedId;
    const dec = noteFeedId ? (s: string) => decryptForFeed(s, noteFeedId) : decrypt;
    const enc = noteFeedId ? (s: string) => encryptForFeed(s, noteFeedId) : encrypt;

    // Merge incoming props over existing ones so fields the editor doesn't
    // track (completed_at, etc.) are never silently dropped. An incoming null
    // removes the field — that's how the editor clears one (e.g. an estimate).
    let existingProps: Record<string, unknown> = {};
    try { existingProps = JSON.parse(dec(rows[0]?.properties) || '{}'); } catch { /* */ }
    const incoming: Record<string, unknown> = JSON.parse(propsJson);
    const mergedProps: Record<string, unknown> = { ...existingProps, ...incoming };
    for (const k of Object.keys(incoming)) if (incoming[k] === null) delete mergedProps[k];
    const merged = JSON.stringify(mergedProps);

    try {
      await db.exec(
        `UPDATE notes SET content = ?, properties = ?, updated_at = ? WHERE id = ?`,
        [enc(astText), enc(merged), Date.now(), noteId]
      );
      setEditingTweet(null);
    } catch (err) {
      if (handleFekError(err)) return;
      throw err;
    }
  }, [db, activeFeedId, decrypt, decryptForFeed, encrypt, encryptForFeed, setEditingTweet]);

  const handleRenameTag = useCallback(async (oldTag: string, newTag: string) => {
    const oldRaw = oldTag.replace(/^#/, '');
    const newRaw = newTag.replace(/^#/, '');
    const escaped = oldRaw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const tagRe = new RegExp(`#${escaped}(?![\\w\\u0400-\\u04FF0-9_])`, 'gi');
    const now = Date.now();
    let count = 0;
    for (const note of allNotes) {
      if (!tagRe.test(note.content)) { tagRe.lastIndex = 0; continue; }
      tagRe.lastIndex = 0;
      const newContent = note.content.replace(tagRe, `#${newRaw}`);
      const fid = note.feed_id || activeFeedId;
      const enc = fid ? (s: string) => encryptForFeed(s, fid) : encrypt;
      putDecryptCache(note.id, now, newContent, note.properties);
      await db.exec(`UPDATE notes SET content = ?, updated_at = ? WHERE id = ?`, [enc(newContent), now, note.id]);
      count++;
    }
    if (count > 0) showToast(`${oldTag} → ${newTag} (${count} ${pluralRu(count, ['шиф', 'шифа', 'шифов'])})`, 'success');
  }, [allNotes, activeFeedId, encrypt, encryptForFeed, db]);

  const handleRenameSkill = useCallback(async (oldName: string, newName: string) => {
    const now = Date.now();
    let count = 0;
    for (const note of allNotes) {
      let props: Record<string, unknown> = {};
      try { props = JSON.parse(note.properties || '{}'); } catch { continue; }
      const skill = props.skill as { name: string; xp: number } | undefined;
      if (!skill || skill.name !== oldName) continue;
      skill.name = newName;
      const newPropsJson = JSON.stringify(props);
      const fid = note.feed_id || activeFeedId;
      const enc = fid ? (s: string) => encryptForFeed(s, fid) : encrypt;
      putDecryptCache(note.id, now, note.content, newPropsJson);
      await db.exec(`UPDATE notes SET properties = ?, updated_at = ? WHERE id = ?`, [enc(newPropsJson), now, note.id]);
      count++;
    }
    if (count > 0) showToast(`«${oldName}» → «${newName}» (${count} ${pluralRu(count, ['шиф', 'шифа', 'шифов'])})`, 'success');
  }, [allNotes, activeFeedId, encrypt, encryptForFeed, db]);

  const executeCopyNote = useCallback(async (noteId: string, sourceFeedId: string | null, targetFeedId: string | null) => {
    if (!db) return;
    const srcDec = sourceFeedId ? (s: string) => decryptForFeed(s, sourceFeedId) : decrypt;
    const tgtEnc = targetFeedId ? (s: string) => encryptForFeed(s, targetFeedId) : encrypt;

    // Load all non-deleted notes in source feed to build the child tree
    const allRows: any[] = sourceFeedId
      ? await db.execO(`SELECT id, parent_id, content, properties FROM notes WHERE feed_id = ? AND is_deleted = 0`, [sourceFeedId])
      : await db.execO(`SELECT id, parent_id, content, properties FROM notes WHERE feed_id IS NULL AND is_deleted = 0`);

    const rowsById = new Map<string, any>();
    const childrenOf = new Map<string, string[]>();
    for (const row of allRows) {
      rowsById.set(row.id, row);
      if (row.parent_id) {
        if (!childrenOf.has(row.parent_id)) childrenOf.set(row.parent_id, []);
        childrenOf.get(row.parent_id)!.push(row.id);
      }
    }

    // BFS: root note + all descendants
    const allIdsToCopy = new Set<string>([noteId]);
    const queue = [noteId];
    while (queue.length) {
      const id = queue.shift()!;
      for (const childId of childrenOf.get(id) ?? []) {
        if (!allIdsToCopy.has(childId)) {
          allIdsToCopy.add(childId);
          queue.push(childId);
        }
      }
    }

    // Map old IDs → new IDs
    const idMap = new Map<string, string>();
    for (const oldId of allIdsToCopy) idMap.set(oldId, 'note-' + uid());

    const now = Date.now();
    await db.exec('BEGIN');
    try {
      let i = 0;
      for (const oldId of allIdsToCopy) {
        const row = rowsById.get(oldId);
        if (!row) continue;
        const newId = idMap.get(oldId)!;
        // Root note becomes top-level in target feed; children keep their relative parent
        const newParentId = row.parent_id && idMap.has(row.parent_id) ? idMap.get(row.parent_id)! : null;
        const encContent = tgtEnc(srcDec(row.content));
        const encProps = tgtEnc(srcDec(row.properties));
        // Match existing sort_key format (plain numeric string) so copies sort
        // alongside other recently-created notes instead of jumping to the bottom.
        const sortKey = (now + i++).toString();
        await db.exec(
          `INSERT INTO notes (id, parent_id, author_id, content, sort_key, properties, feed_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
          [newId, newParentId, nostrPubKey || 'local-user', encContent, sortKey, encProps, targetFeedId, now, now]
        );
      }
      await db.exec('COMMIT');
    } catch (e) {
      try { await db.exec('ROLLBACK'); } catch { /* */ }
      if (handleFekError(e)) { setCopyNoteModal(null); return; }
      showToast('Ошибка при копировании', 'error');
      throw e;
    }

    const total = allIdsToCopy.size;
    showToast(total === 1 ? 'Шиф скопирован' : `Скопировано ${total} шифов`, 'success');
    setCopyNoteModal(null);
  }, [db, decrypt, decryptForFeed, encrypt, encryptForFeed, nostrPubKey, setCopyNoteModal]);

  return {
    feedEncrypt, handleFekError,
    insertRootNote, handleInlineReply, insertNoteTree, handleEditSubmit,
    handleRenameTag, handleRenameSkill, executeCopyNote,
  };
}
