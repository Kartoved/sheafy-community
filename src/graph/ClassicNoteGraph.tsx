import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowUpRight, Focus, GitBranch, Link2, Minus, Plus, X } from 'lucide-react';
import type { Note } from '../db/hooks';
import { TiptapRender } from '../editor/TiptapViewer';
import { buildGraphIndex, cardContent, neighbors, PAGE_SIZE, RELATION_LABEL, type GraphIndex, type Neighbor } from './model';
import './graph.css';

interface Props {
  notes: readonly Note[];
  initialId: string;
  feedId: string | null;
  feedName: string;
  onClose: () => void;
  onOpenNote: (id: string) => void;
}

export const GraphCard = memo(function GraphCard({ note, center = false, relations = [], onFocus, onOpen }: {
  note: Note; center?: boolean; relations?: Neighbor['relations']; onFocus: (id: string) => void; onOpen: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(center);
  const [overflow, setOverflow] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const content = useMemo(() => cardContent(note.content, expanded), [note.content, expanded]);
  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const measure = () => setOverflow(el.scrollHeight > el.clientHeight + 2);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [content.ast]);
  return <article className={`ng-card${center ? ' ng-card-center' : ''}`} data-graph-id={note.id}>
    <div className="ng-card-label">
      {center ? <><Focus size={13} /> В центре карты</> : relations.map(r => RELATION_LABEL[r]).join(' · ')}
    </div>
    <div ref={contentRef} className={`ng-content${expanded ? ' ng-content-full' : ''}`}>
      {note.content ? <TiptapRender astString={content.ast} /> : <p className="ng-muted">Пустой шиф</p>}
    </div>
    {(expanded || overflow || content.truncated) && <button className="ng-read-more" onClick={() => setExpanded(v => !v)}>
      {expanded ? 'Свернуть текст' : 'Читать целиком'}
    </button>}
    <footer className="ng-card-actions">
      {!center && <button onClick={() => onFocus(note.id)}><Focus size={13} /> В центр</button>}
      <button onClick={() => onOpen(note.id)}><ArrowUpRight size={13} /> Открыть шиф</button>
    </footer>
  </article>;
});

export default function NoteGraph({ notes, initialId, feedId, feedName, onClose, onOpenNote }: Props) {
  const [index, setIndex] = useState<GraphIndex | null>(null);
  const [error, setError] = useState('');
  const [path, setPath] = useState([initialId]);
  const focusId = path[path.length - 1];
  const [branches, setBranches] = useState(true);
  const [links, setLinks] = useState(true);
  const [pages, setPages] = useState({ left: 0, right: 0 });
  const [zoom, setZoom] = useState(1);
  const [geometry, setGeometry] = useState({ width: 1180, height: 600, paths: [] as { d: string; branch: boolean }[] });
  const [notice, setNotice] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const closeCallback = useRef(onClose);
  closeCallback.current = onClose;

  useEffect(() => {
    const controller = new AbortController();
    buildGraphIndex(notes, feedId, controller.signal).then(setIndex).catch(() => {
      if (!controller.signal.aborted) setError('Не удалось построить связи. Закрой карту и попробуй снова.');
    });
    return () => controller.abort();
  }, [notes, feedId]);

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const root = document.getElementById('root');
    const wasInert = root?.inert;
    if (root) root.inert = true;
    closeRef.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeCallback.current(); return; }
      if (e.key === 'Tab') {
        const items = [...(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], [tabindex="0"]') || [])];
        const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
        if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
      }
      // Keep feed shortcuts from editing/deleting the note behind the graph.
      e.stopImmediatePropagation();
    };
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('keydown', key, true);
      if (root) root.inert = wasInert ?? false;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);

  const neighborhood = useMemo(() => index ? neighbors(index, focusId, branches, links) : { left: [], right: [], total: 0 }, [index, focusId, branches, links]);
  const left = neighborhood.left.slice(pages.left * PAGE_SIZE, (pages.left + 1) * PAGE_SIZE);
  const right = neighborhood.right.slice(pages.right * PAGE_SIZE, (pages.right + 1) * PAGE_SIZE);
  const center = index?.notes.get(focusId);

  const focus = useCallback((id: string) => {
    if (!index?.notes.has(id)) { setNotice('Этот шиф недоступен в текущем потоке.'); return; }
    setPath(p => p[p.length - 1] === id ? p : [...p.slice(-49), id]);
    setPages({ left: 0, right: 0 });
    setNotice('');
  }, [index]);

  const centerView = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const viewport = viewportRef.current;
    const board = boardRef.current;
    const card = board?.querySelector<HTMLElement>('.ng-card-center');
    if (!viewport || !board || !card) return;
    const r = card.getBoundingClientRect(), b = board.getBoundingClientRect();
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    viewport.scrollTo({ left: r.left - b.left + r.width / 2 - viewport.clientWidth / 2, top: viewport.clientWidth <= 640 ? Math.max(0, r.top - b.top - 40) : 0, behavior: reduced ? 'auto' : behavior });
  }, []);

  useLayoutEffect(() => {
    const board = boardRef.current;
    if (!board || !center) return;
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const b = board.getBoundingClientRect();
        const nodes = [...board.querySelectorAll<HTMLElement>('[data-graph-id]')];
        const root = nodes.find(el => el.dataset.graphId === focusId);
        if (!root) return;
        const r = root.getBoundingClientRect();
        const relationMap = new Map([...neighborhood.left, ...neighborhood.right].map(n => [n.note.id, n.relations]));
        const paths = nodes.filter(el => el !== root).map(el => {
          const n = el.getBoundingClientRect();
          const isLeft = n.left < r.left;
          const x1 = ((isLeft ? n.right : r.right) - b.left) / zoom;
          const x2 = ((isLeft ? r.left : n.left) - b.left) / zoom;
          const y1 = ((isLeft ? n.top : r.top) - b.top) / zoom + 38;
          const y2 = ((isLeft ? r.top : n.top) - b.top) / zoom + 38;
          const mid = (x1 + x2) / 2;
          const rel = relationMap.get(el.dataset.graphId!) || [];
          return { d: `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`, branch: rel.includes('parent') || rel.includes('child') };
        });
        setGeometry({ width: board.offsetWidth, height: board.offsetHeight, paths });
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(board);
    board.querySelectorAll('[data-graph-id]').forEach(el => observer.observe(el));
    measure();
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [center, focusId, neighborhood, pages, zoom]);

  useEffect(() => {
    if (!center) return;
    const frame = requestAnimationFrame(() => centerView('auto'));
    return () => cancelAnimationFrame(frame);
  }, [center, zoom, centerView]);

  const group = (side: 'left' | 'right', items: Neighbor[]) => {
    const all = neighborhood[side];
    return <section className={`ng-column ng-column-${side}`} aria-label={side === 'left' ? 'Родитель и входящие ссылки' : 'Продолжения и исходящие ссылки'}>
      <div className="ng-column-title">{side === 'left' ? 'Родитель и упоминания' : 'Продолжения и ссылки'} <span>{all.length}</span></div>
      {items.map(item => <GraphCard key={item.note.id} {...item} onFocus={focus} onOpen={onOpenNote} />)}
      {!all.length && <div className="ng-empty-lane">{side === 'left' ? 'Здесь появятся родитель ветки и шифы, которые ссылаются на выбранный.' : 'Здесь появятся продолжения ветки и шифы по ссылкам из выбранного.'}</div>}
      {all.length > PAGE_SIZE && <nav className="ng-pagination" aria-label="Страницы связей">
        <button disabled={pages[side] === 0} onClick={() => setPages(p => ({ ...p, [side]: p[side] - 1 }))}>Назад</button>
        <span>{pages[side] * PAGE_SIZE + 1}–{Math.min((pages[side] + 1) * PAGE_SIZE, all.length)} / {all.length}</span>
        <button disabled={(pages[side] + 1) * PAGE_SIZE >= all.length} onClick={() => setPages(p => ({ ...p, [side]: p[side] + 1 }))}>Дальше</button>
      </nav>}
    </section>;
  };

  return createPortal(<div ref={dialogRef} className="sn-portal-note-graph" role="dialog" aria-modal="true" aria-labelledby="ng-title">
    <header className="ng-header">
      <div className="ng-heading"><span className="ng-eyebrow">КАРТА ПОТОКА · ЛОКАЛЬНЫЙ ПРОТОТИП</span><h2 id="ng-title">Связи шифа <span>{feedName}</span></h2></div>
      <button ref={closeRef} className="ng-icon-button" aria-label="Закрыть карту" onClick={onClose}><X size={21} /></button>
    </header>
    <div className="ng-toolbar">
      <button disabled={path.length < 2} onClick={() => { setPath(p => p.slice(0, -1)); setPages({ left: 0, right: 0 }); }}><ArrowLeft size={15} /> Назад</button>
      <div className="ng-filters" aria-label="Типы связей">
        <button aria-pressed={branches} onClick={() => { setBranches(v => !v); setPages({ left: 0, right: 0 }); }}><GitBranch size={15} /> Ветки</button>
        <button aria-pressed={links} onClick={() => { setLinks(v => !v); setPages({ left: 0, right: 0 }); }}><Link2 size={15} /> Ссылки</button>
      </div>
      <div className="ng-zoom">
        <button aria-label="Уменьшить карту" disabled={zoom <= .6} onClick={() => setZoom(z => Math.max(.6, +(z - .1).toFixed(1)))}><Minus size={15} /></button>
        <span>{Math.round(zoom * 100)}%</span>
        <button aria-label="Увеличить карту" disabled={zoom >= 1.3} onClick={() => setZoom(z => Math.min(1.3, +(z + .1).toFixed(1)))}><Plus size={15} /></button>
        <button aria-label="К выбранному шифу" onClick={() => centerView()}><Focus size={16} /></button>
      </div>
    </div>
    <div className="ng-announcement" role="status">{notice || (index ? `${neighborhood.total} связанных шифов · ${Math.min(neighborhood.left.length, PAGE_SIZE) + Math.min(neighborhood.right.length, PAGE_SIZE)} на карте` : 'Собираем связи текущего потока…')}</div>
    {error ? <p role="alert" className="ng-message">{error}</p> : !index ? <div className="ng-message">Подготавливаем карту…</div> : !center ? <div className="ng-message">Шиф недоступен. Закрой карту и выбери другой шиф.</div> : <>
      <div className="ng-viewport" ref={viewportRef} tabIndex={0} aria-label="Карта связей, прокручивается в обе стороны"
        onPointerDown={e => {
          if (e.pointerType !== 'mouse' || e.button !== 0 || (e.target as HTMLElement).closest('article, button, a')) return;
          pointer.current = { x: e.clientX, y: e.clientY, left: e.currentTarget.scrollLeft, top: e.currentTarget.scrollTop };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={e => { if (pointer.current) { e.currentTarget.scrollLeft = pointer.current.left - e.clientX + pointer.current.x; e.currentTarget.scrollTop = pointer.current.top - e.clientY + pointer.current.y; } }}
        onPointerUp={() => { pointer.current = null; }} onPointerCancel={() => { pointer.current = null; }}
        onClickCapture={e => {
          const anchor = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[data-note-id]');
          if (anchor) { e.preventDefault(); e.stopPropagation(); focus(anchor.dataset.noteId!); }
        }}>
        <div className="ng-scaled" style={{ width: geometry.width * zoom, height: geometry.height * zoom }}>
          <div className="ng-board" ref={boardRef} style={{ transform: `scale(${zoom})` }}>
            <svg className="ng-connections" width={geometry.width} height={geometry.height} aria-hidden="true">
              {geometry.paths.map((edge, i) => <path key={i} d={edge.d} className={edge.branch ? 'ng-edge-branch' : 'ng-edge-link'} />)}
            </svg>
            {group('left', left)}
            <section className="ng-center" aria-label="Выбранный шиф">
              <GraphCard key={focusId} note={center} center onFocus={focus} onOpen={onOpenNote} />
              {!neighborhood.total && <p className="ng-empty">{!branches && !links ? 'Включи ветки или ссылки, чтобы увидеть связи.' : 'Пока связей нет. Добавь продолжение ветки или ссылку через [[ в тексте шифа.'}</p>}
            </section>
            {group('right', right)}
          </div>
        </div>
      </div>
      <footer className="ng-footer"><span><i /> Ветка <i className="ng-legend-link" /> Ссылка</span><span>Снимок при открытии · Перемещай карту · «В центр» раскрывает окружение</span></footer>
    </>}
  </div>, document.body);
}
