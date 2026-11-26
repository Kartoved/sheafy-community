import { useCallback } from 'react';
import { useDB } from '../db/DBContext';
import { useCrypto } from '../crypto/CryptoContext';
import { showToast } from '../components/Toast';
import { triggerDownload } from '../utils/download';

export interface ExportImportActions {
  exportFeedMD: (feedId: string, feedName: string) => Promise<void>;
  exportAllMD: () => Promise<void>;
}

// Markdown export — the way to take notes out of Sheafy in the clear. The
// sealed backup file (export + import) lives in useBackupActions, next to the
// restore logic it shares.
export function useExportImport(): ExportImportActions {
  const db = useDB();
  const { decrypt, decryptForFeed } = useCrypto();

  const exportFeedMD = useCallback(async (feedId: string, feedName: string) => {
    const { formatNotesAsMarkdown } = await import('../utils/markdownExport');
    const rows = await db.execO(
      `SELECT id, parent_id, content, sort_key, created_at, properties, author_id, feed_id
       FROM notes WHERE feed_id = ? AND is_deleted = 0`,
      [feedId]
    ) as any[];
    const decryptedRows = rows.map(r => ({
      ...r,
      content: decryptForFeed(r.content, r.feed_id),
      properties: r.properties ? decryptForFeed(r.properties, r.feed_id) : null,
    }));
    const markdown = formatNotesAsMarkdown(decryptedRows);
    triggerDownload(
      new Blob([markdown], { type: 'text/markdown;charset=utf-8' }),
      `${feedName.replace(/[^a-z0-9а-яё]/gi, '_')}.md`,
    );
    showToast('Экспорт готов', 'success');
  }, [db, decryptForFeed]);

  const exportAllMD = useCallback(async () => {
    const JSZip = (await import('jszip')).default;
    const { formatNotesAsMarkdown } = await import('../utils/markdownExport');

    const zip = new JSZip();
    const feedRows = await db.execO(`SELECT id, name FROM feeds`) as any[];
    const usedNames = new Set<string>();

    for (const f of feedRows) {
      const feedName = decrypt(f.name) || 'Unnamed';
      let safeName = feedName.replace(/[^a-z0-9а-яё \-_]/gi, '_').trim() || f.id;
      // Ensure unique filename per zip entry.
      const original = safeName;
      let counter = 1;
      while (usedNames.has(safeName.toLowerCase())) {
        safeName = `${original}_${counter}`;
        counter++;
      }
      usedNames.add(safeName.toLowerCase());

      const rows = await db.execO(
        `SELECT id, parent_id, content, sort_key, created_at, properties, author_id
         FROM notes WHERE feed_id = ? AND is_deleted = 0`,
        [f.id]
      ) as any[];
      if (rows.length === 0) continue;

      const decryptedRows = rows.map(r => ({
        ...r,
        content: f.id ? decryptForFeed(r.content, f.id) : decrypt(r.content),
        properties: r.properties ? (f.id ? decryptForFeed(r.properties, f.id) : decrypt(r.properties)) : null,
      }));
      zip.file(`${safeName}.md`, formatNotesAsMarkdown(decryptedRows));
    }

    const content = await zip.generateAsync({ type: 'blob' });
    triggerDownload(content, `sheafy-markdown-export-${new Date().toISOString().slice(0, 10)}.zip`);
    showToast('Экспорт готов', 'success');
  }, [db, decrypt, decryptForFeed]);

  return { exportFeedMD, exportAllMD };
}
